import { logSwapBack } from "./onchain.js";
import type { Address, Hex } from "viem";
import type { DatabaseSync } from "node:sqlite";
import { conversionCalls, type Call, type FirmQuote } from "./textile.js";
import { CURRENCIES, currency, fromBase, money } from "./currencies.js";
import { now, type Business } from "./db.js";

/**
 * Returned money goes back to dollars. A v2 team's float is USD₮; payouts in other currencies are bought
 * and sent in one batch, so a payout currency sitting in the group wallet is money a member sent back.
 * The agent sells it on Textile for USD₮ when its key allows that (keys granted since returns were added
 * can approve each payout currency to Textile, capped per day). Older keys can't: the owner is told once
 * and swaps it from the group page with the passkey.
 */
export type SweepDeps = {
  db: DatabaseSync;
  balanceOf(token: Address, wallet: Address): Promise<bigint>;
  /** Textile quote selling exactly `sellUnits` of `token` for USD₮, the group wallet as taker. */
  quoteSell(taker: Address, token: Address, sellUnits: bigint): Promise<FirmQuote>;
  run(business: Business, calls: Call[]): Promise<Hex>;
  reportSwap(q: FirmQuote, tx: Hex): Promise<void>;
  tellOwner?(business: Business, text: string): Promise<void>;
  publicUrl?: string;
};

export type SweepResult = { currency: string; amount: number; outcome: "swapped" | "owner" | "below_minimum" | "failed"; tx?: Hex; usd?: number; note?: string };

/** Can this saved agent key approve `token` (to Textile)? Read from the permissions it was granted. */
export function keyCanSell(sessionJson: string | null | undefined, token: Address): boolean {
  if (!sessionJson) return false;
  try {
    const p = JSON.parse(sessionJson)?.permissions ?? {};
    const calls: { to?: string; signature?: string }[] = p.calls ?? [];
    const spend: { token?: string }[] = p.spend ?? [];
    const t = token.toLowerCase();
    return calls.some((c) => c.to?.toLowerCase() === t && /^approve\(/.test(c.signature ?? "")) && spend.some((x) => x.token?.toLowerCase() === t);
  } catch {
    return false;
  }
}

function ensure(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS sweeps (id INTEGER PRIMARY KEY, business_id INTEGER, currency TEXT, amount REAL, outcome TEXT, tx TEXT, usd REAL, note TEXT, created_at INTEGER)`);
}

const running = new Set<number>();

export async function sweep(d: SweepDeps, b: Business): Promise<SweepResult[]> {
  if (b.version !== 2 || !b.policy || running.has(b.id)) return [];
  running.add(b.id);
  ensure(d.db);
  const out: SweepResult[] = [];
  try {
    for (const code of Object.keys(CURRENCIES)) {
      if (code === "USDT") continue;
      const c = currency(code);
      const bal = await d.balanceOf(c.address, b.wallet as Address).catch(() => 0n);
      if (bal === 0n) continue;
      const amount = fromBase(code, bal);
      if (!keyCanSell(b.session_json, c.address)) {
        // Tell the owner once per balance (a new return changes the balance, so they hear about that too).
        const told = d.db.prepare("SELECT 1 FROM sweeps WHERE business_id = ? AND currency = ? AND outcome = 'owner' AND amount = ?").get(b.id, code, amount);
        if (!told) {
          d.db.prepare("INSERT INTO sweeps (business_id, currency, amount, outcome, created_at) VALUES (?, ?, ?, 'owner', ?)").run(b.id, code, amount, now());
          await d.tellOwner?.(b, `${money(code, amount)} returned by a member is in the group wallet. Swap it back to USD₮ from the group page with one passkey tap${d.publicUrl ? `: ${d.publicUrl}/owner.html` : "."}`).catch(() => {});
        }
        out.push({ currency: code, amount, outcome: "owner" });
        continue;
      }
      let q: FirmQuote;
      try {
        q = await d.quoteSell(b.wallet as Address, c.address, bal);
      } catch (e: any) {
        const msg = String(e?.message ?? e);
        // Textile won't take less than about $1: it stays until the next return in this currency tops it up.
        out.push({ currency: code, amount, outcome: /minimum/i.test(msg) ? "below_minimum" : "failed", note: msg.slice(0, 200) });
        continue;
      }
      try {
        const tx = await d.run(b, conversionCalls(q, c.address));
        await d.reportSwap(q, tx).catch(() => {});
        const usd = Number(q.buyAmount) / 1e6;
        d.db.prepare("INSERT INTO sweeps (business_id, currency, amount, outcome, tx, usd, created_at) VALUES (?, ?, ?, 'swapped', ?, ?, ?)").run(b.id, code, amount, tx, usd, now());
        logSwapBack(d.db, b.id, tx, code, amount, usd);
        await d.tellOwner?.(b, `Swapped ${money(code, amount)} returned by a member back to ${money("USDT", Math.round(usd * 100) / 100)} USD₮ in the float.`).catch(() => {});
        out.push({ currency: code, amount, outcome: "swapped", tx, usd });
      } catch (e: any) {
        const note = String(e?.message ?? e).slice(0, 300);
        console.error(`[sweep] ${b.name} ${code}:`, note);
        d.db.prepare("INSERT INTO sweeps (business_id, currency, amount, outcome, note, created_at) VALUES (?, ?, ?, 'failed', ?, ?)").run(b.id, code, amount, note, now());
        out.push({ currency: code, amount, outcome: "failed", note });
      }
    }
  } finally {
    running.delete(b.id);
  }
  return out;
}
