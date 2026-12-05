import { decodeEventLog, parseAbi, type Address, type Hex } from "viem";
import type { DatabaseSync } from "node:sqlite";
import { publicClient, TOKENS } from "./chain.js";
import { now, type Business, type Staff } from "./db.js";
import { CURRENCIES, currency, memberCur } from "./currencies.js";

const transferAbi = parseAbi(["event Transfer(address indexed from, address indexed to, uint256 value)"]);

export type Transfer = { from: Address; to: Address; amount: number; logIndex: number };

/** Transfers of several payout currencies in one transaction, reading the receipt once. */
export async function transfersByCurrency(hash: Hex, codes: string[]): Promise<{ byCurrency: Map<string, Transfer[]>; time: number; ok: boolean }> {
  const receipt = await publicClient.getTransactionReceipt({ hash });
  const block = await publicClient.getBlock({ blockNumber: receipt.blockNumber });
  const byCurrency = new Map<string, Transfer[]>();
  for (const code of codes) {
    const c = currency(code);
    const list: Transfer[] = [];
    for (const log of receipt.logs) {
      if (log.address.toLowerCase() !== c.address.toLowerCase()) continue;
      try {
        const ev = decodeEventLog({ abi: transferAbi, data: log.data, topics: log.topics });
        list.push({ from: ev.args.from, to: ev.args.to, amount: Number(ev.args.value) / 10 ** c.decimals, logIndex: log.logIndex });
      } catch {}
    }
    if (list.length) byCurrency.set(code, list);
  }
  return { byCurrency, time: Number(block.timestamp), ok: receipt.status === "success" };
}

/** cNGN transfers inside one transaction, with the block time. */
/** Transfers of one token in a transaction (cNGN by default), amounts in whole units. */
export async function cngnTransfersIn(hash: Hex, token: Address = TOKENS.cNGN, decimals = 6): Promise<{ transfers: Transfer[]; time: number; ok: boolean }> {
  const receipt = await publicClient.getTransactionReceipt({ hash });
  const block = await publicClient.getBlock({ blockNumber: receipt.blockNumber });
  const transfers: Transfer[] = [];
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== token.toLowerCase()) continue;
    try {
      const ev = decodeEventLog({ abi: transferAbi, data: log.data, topics: log.topics });
      transfers.push({ from: ev.args.from, to: ev.args.to, amount: Number(ev.args.value) / 10 ** decimals, logIndex: log.logIndex });
    } catch {}
  }
  return { transfers, time: Number(block.timestamp), ok: receipt.status === "success" };
}

function ensureReturns(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS change_returns (hash TEXT, log_index INTEGER, business_id INTEGER, staff_id INTEGER, amount REAL, created_at INTEGER, PRIMARY KEY (hash, log_index));
           CREATE TABLE IF NOT EXISTS scan_state (business_id INTEGER PRIMARY KEY, last_block INTEGER)`);
  // v2: returns carry their currency (NULL = cNGN from a v1 store).
  const cols = db.prepare("PRAGMA table_info(change_returns)").all() as { name: string }[];
  if (!cols.some((c) => c.name === "currency")) db.exec("ALTER TABLE change_returns ADD COLUMN currency TEXT");
}

/**
 * Change returned: cNGN sent from a staff wallet back to the store wallet. Scans new blocks since
 * the last scan and records each return once.
 */
export async function scanChangeReturns(db: DatabaseSync, b: Business): Promise<{ staff: Staff; amount: number; hash: string; currency: string }[]> {
  ensureReturns(db);
  const staff = db.prepare("SELECT * FROM staff WHERE business_id = ?").all(b.id) as Staff[];
  if (!staff.length) return [];
  const latest = await publicClient.getBlockNumber();
  const state = db.prepare("SELECT last_block FROM scan_state WHERE business_id = ?").get(b.id) as { last_block: number } | undefined;
  const from = state ? BigInt(state.last_block) + 1n : latest - 5000n;
  if (from > latest) return [];
  const to = from + 9000n < latest ? from + 9000n : latest;
  const v2 = b.version === 2;
  // Change comes back in the currency of the advance it's from, which on v2 can be any payout currency
  // (members may pick one per request): scan each of them for every member; v1 stores are naira only.
  const byCur = new Map<string, Staff[]>();
  for (const code of v2 ? Object.keys(CURRENCIES) : ["cNGN"]) byCur.set(code, staff);
  const found: { staff: Staff; amount: number; hash: string; currency: string }[] = [];
  for (const [code, group] of byCur) {
    const c = currency(code);
    const logs = await publicClient.getLogs({
      address: c.address,
      event: transferAbi[0],
      args: { from: group.map((s) => s.wallet as Address), to: b.wallet as Address },
      fromBlock: from,
      toBlock: to,
    });
    for (const log of logs) {
      const s = group.find((x) => x.wallet.toLowerCase() === String(log.args.from).toLowerCase());
      if (!s) continue;
      const amount = Number(log.args.value!) / 10 ** c.decimals;
      const r = db
        .prepare("INSERT OR IGNORE INTO change_returns (hash, log_index, business_id, staff_id, amount, created_at, currency) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(log.transactionHash, log.logIndex, b.id, s.id, amount, now(), v2 ? code : null);
      if (r.changes) found.push({ staff: s, amount, hash: log.transactionHash, currency: code });
    }
  }
  db.prepare("INSERT INTO scan_state (business_id, last_block) VALUES (?, ?) ON CONFLICT (business_id) DO UPDATE SET last_block = excluded.last_block").run(b.id, Number(to));
  return found;
}

/**
 * Change a member still owes, per currency: receipt change minus what they've sent back, in the currency
 * of each advance. v1 stores count naira rows only (currency NULL); v2 teams count rows with a currency,
 * so a team doesn't inherit naira change from its v1 days.
 */
export function owedByCurrency(db: DatabaseSync, staffId: number): { currency: string; amount: number }[] {
  ensureReturns(db);
  const row = db.prepare("SELECT b.version FROM staff s JOIN businesses b ON b.id = s.business_id WHERE s.id = ?").get(staffId) as { version: number | null } | undefined;
  if (!row) return [];
  if (row.version !== 2) {
    const due = (db.prepare("SELECT COALESCE(SUM(amount - receipt_amount),0) AS d FROM requests WHERE staff_id = ? AND status = 'retired' AND currency IS NULL").get(staffId) as { d: number }).d;
    const back = (db.prepare("SELECT COALESCE(SUM(amount),0) AS r FROM change_returns WHERE staff_id = ? AND currency IS NULL").get(staffId) as { r: number }).r;
    const gone = (db.prepare("SELECT COALESCE(SUM(amount),0) AS f FROM change_forgiven WHERE staff_id = ? AND currency IS NULL").get(staffId) as { f: number }).f;
    const n = Math.max(0, Math.round((due - back - gone) * 100) / 100);
    return n > 0 ? [{ currency: "cNGN", amount: n }] : [];
  }
  const due = db.prepare("SELECT currency, COALESCE(SUM(amount - receipt_amount),0) AS d FROM requests WHERE staff_id = ? AND status = 'retired' AND currency IS NOT NULL GROUP BY currency").all(staffId) as { currency: string; d: number }[];
  const back = new Map((db.prepare("SELECT currency, COALESCE(SUM(amount),0) AS r FROM change_returns WHERE staff_id = ? AND currency IS NOT NULL GROUP BY currency").all(staffId) as { currency: string; r: number }[]).map((x) => [x.currency, x.r]));
  const gone = new Map((db.prepare("SELECT currency, COALESCE(SUM(amount),0) AS f FROM change_forgiven WHERE staff_id = ? AND currency IS NOT NULL GROUP BY currency").all(staffId) as { currency: string; f: number }[]).map((x) => [x.currency, x.f]));
  return due
    .map((x) => ({ currency: x.currency, amount: Math.max(0, Math.round((x.d - (back.get(x.currency) ?? 0) - (gone.get(x.currency) ?? 0)) * 100) / 100) }))
    .filter((x) => x.amount > 0)
    .sort((a, b) => b.amount - a.amount);
}

/** The change a member owes first (largest), with its currency; null when they owe nothing. */
export function owedNow(db: DatabaseSync, staffId: number): { currency: string; amount: number } | null {
  return owedByCurrency(db, staffId)[0] ?? null;
}

/** How much change a member owes in one currency (default: whatever they owe first). */
export function changeOwed(db: DatabaseSync, staffId: number, code?: string): number {
  const all = owedByCurrency(db, staffId);
  return (code ? all.find((x) => x.currency === code) : all[0])?.amount ?? 0;
}

/** Stores the transfers in `hash` from the member to the group wallet as change returned; each log once. */
export function recordReturns(db: DatabaseSync, b: Business, s: Staff, hash: string, transfers: { from: string; to: string; amount: number; logIndex?: number }[], code: string | null): number {
  ensureReturns(db);
  let total = 0;
  transfers.forEach((t, i) => {
    if (t.from.toLowerCase() !== s.wallet.toLowerCase() || t.to.toLowerCase() !== b.wallet.toLowerCase()) return;
    const r = db
      .prepare("INSERT OR IGNORE INTO change_returns (hash, log_index, business_id, staff_id, amount, created_at, currency) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(hash, t.logIndex ?? i, b.id, s.id, t.amount, now(), code);
    if (r.changes) total += t.amount;
  });
  return total;
}

/** Records a change return straight from its transaction hash (the staff page calls this right after sending). */
export async function recordReturnTx(db: DatabaseSync, b: Business, s: Staff, hash: Hex): Promise<number> {
  ensureReturns(db);
  const v2 = b.version === 2;
  let total = 0;
  const { byCurrency, ok } = await transfersByCurrency(hash, v2 ? Object.keys(CURRENCIES) : ["cNGN"]);
  if (!ok) return 0;
  for (const [code, transfers] of byCurrency) total += recordReturns(db, b, s, hash, transfers, v2 ? code : null);
  return total;
}

/** What the group owes a member for receipts over their advance (accepted by the owner), not yet paid back. */
export function owedToMember(db: DatabaseSync, staffId: number): { requestId: number; currency: string; amount: number; purpose: string }[] {
  return (db.prepare("SELECT id, currency, settle_amount, purpose FROM requests WHERE staff_id = ? AND settle = 'owed_to_member' AND paid_back_by IS NULL AND settle_amount > 0 ORDER BY id").all(staffId) as any[]).map((r) => ({
    requestId: r.id, currency: r.currency ?? "cNGN", amount: r.settle_amount, purpose: r.purpose,
  }));
}

/**
 * A returned local stablecoin swapped back to USD₮ on Textile FX (the sell side of the same service),
 * written to the public log like any other transaction: "5,000 cNGN -> 3.41 USDT".
 */
export function logSwapBack(db: DatabaseSync, businessId: number, hash: string, code: string, amount: number, usd: number, team = 0) {
  const fmt = (n: number, dp: number) => n.toLocaleString("en-US", { maximumFractionDigits: dp });
  db.prepare("INSERT OR IGNORE INTO txlog (hash, business_id, kind, detail, counterparty, team, created_at) VALUES (?, ?, 'swapback', ?, NULL, ?, ?)").run(
    hash, businessId, `${fmt(amount, 2)} ${code} -> ${fmt(usd, 2)} USDT`, team, Math.floor(Date.now() / 1000),
  );
}

/** Swap-backs recorded before they were logged publicly: copied from the sweeps table, once. */
export function backfillSwapBacks(db: DatabaseSync): number {
  db.exec(`CREATE TABLE IF NOT EXISTS sweeps (id INTEGER PRIMARY KEY, business_id INTEGER, currency TEXT, amount REAL, outcome TEXT, tx TEXT, usd REAL, note TEXT, created_at INTEGER)`);
  const rows = db
    .prepare("SELECT business_id, currency, amount, tx, usd, created_at FROM sweeps WHERE outcome = 'swapped' AND tx IS NOT NULL AND tx NOT IN (SELECT hash FROM txlog)")
    .all() as { business_id: number; currency: string; amount: number; tx: string; usd: number; created_at: number }[];
  const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
  for (const r of rows)
    db.prepare("INSERT OR IGNORE INTO txlog (hash, business_id, kind, detail, counterparty, team, created_at) VALUES (?, ?, 'swapback', ?, NULL, 0, ?)").run(
      r.tx, r.business_id, `${fmt(r.amount)} ${r.currency} -> ${fmt(r.usd ?? 0)} USDT`, r.created_at,
    );
  return rows.length;
}
