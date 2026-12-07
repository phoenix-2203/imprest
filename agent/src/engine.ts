import { inLine } from "./queue.js";
import { encodeFunctionData, keccak256, concat, toHex, type Address, type Hex } from "viem";
import type { DatabaseSync } from "node:sqlite";
import { policyAbi, toUnits, fromUnits, TOKENS } from "./chain.js";
import { check, parseRequest, type Category, onchainId, memoHash, fmt, type Limits } from "./rules.js";
import { conversionCalls, type Call, type FirmQuote } from "./textile.js";
import { now, type Business, type PettyRequest, type Staff } from "./db.js";
import { judge, referenceIn, fingerprint, type Reading } from "./receipt.js";
import { describeBill, type Bill, type BillReceipt } from "./bills.js";
import { CURRENCIES, PRESETS, currency, detectCurrency, limitMoney, reqMoney, money, units } from "./currencies.js";
import { teamAbi } from "./chain.js";
import { owedByCurrency, owedToMember, recordReturns } from "./onchain.js";

/** What the engine needs from the outside world; swapped for fakes in tests. */
export type Deps = {
  db: DatabaseSync;
  readLimits(policy: Address, staff: Address): Promise<Omit<Limits, "dailyLeft" | "floatLeft" | "perRequest"> & { dailyLeft: bigint; floatLeft: bigint; perRequestUnits: bigint }>;
  cngnBalance(wallet: Address): Promise<bigint>;
  quote(taker: Address, buyAmount: bigint): Promise<FirmQuote>;
  reportSwap(q: FirmQuote, tx: Hex): Promise<void>;
  run(business: Business, calls: Call[]): Promise<Hex>;
  bufferNaira: number;
  /** Our own test businesses: their transactions are labelled team and never counted as users. */
  isTeam?: (businessWallet: string) => boolean;
  /** Reads a receipt photo (OCR + model). Without it, the staff member's typed amount is taken as is. */
  readReceipt?: (bytes: Uint8Array) => Promise<Reading & { text: string }>;
  /** cNGN transfers in a transaction, for retiring an advance with an onchain payment instead of a photo. */
  /** v2: a firm Textile quote with the float (group wallet) as taker, buying exactly `buyUnits` of `token` with USD₮. */
  quoteFor?: (taker: Address, token: Address, buyUnits: bigint) => Promise<FirmQuote>;
  readTransfers?: (hash: Hex, token?: Address, decimals?: number) => Promise<{ transfers: { from: string; to: string; amount: number; logIndex?: number }[]; time: number; ok: boolean }>;
  /** v2: swaps payout currencies sitting in the group wallet (returned money) back to USD₮. Never throws. */
  sweep?: (business: Business) => Promise<void>;
  /** Independent onchain confirmation (paid x402 RPC on buy). Runs after the reply; never blocks staff. */
  confirmTx?: (hash: Hex) => Promise<boolean>;
  /** Pays a bill from the float over x402 (AbaPay, USD₮ on Celo) and returns AbaPay's confirmation. */
  payBill?: (business: Business, bill: Bill) => Promise<BillReceipt>;
};

export type Outcome = { ok: boolean; message: string; request?: PettyRequest };

const getBusiness = (d: Deps, id: number) => d.db.prepare("SELECT * FROM businesses WHERE id = ?").get(id) as Business;
const getStaff = (d: Deps, id: number) => d.db.prepare("SELECT * FROM staff WHERE id = ?").get(id) as Staff;
/** onchain_id is UNIQUE: rows get a throwaway id until the real one is known (bills keep theirs). */
const tempId = () => `pending:${Date.now()}:${Math.random().toString(36).slice(2)}`;

export const getRequest = (d: Deps, id: number) => d.db.prepare("SELECT * FROM requests WHERE id = ?").get(id) as PettyRequest | undefined;

function logTx(d: Deps, hash: Hex, businessId: number, kind: string, detail: string, counterparty: string | null) {
  const team = d.isTeam?.(getBusiness(d, businessId).wallet) ? 1 : 0;
  d.db
    .prepare("INSERT OR IGNORE INTO txlog (hash, business_id, kind, detail, counterparty, team, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(hash, businessId, kind, detail, counterparty, team, now());
  if (d.confirmTx && kind !== "convert") {
    d.confirmTx(hash)
      .then((ok) => {
        d.db.prepare("UPDATE txlog SET verified = ? WHERE hash = ?").run(ok ? 1 : 0, hash);
        console.log(`[x402] ${kind} ${hash.slice(0, 10)} ${ok ? "confirmed" : "NOT confirmed"} via Chainstack on buy ($0.01 USD₮)`);
      })
      .catch((e) => console.error(`[x402] confirm failed for ${hash.slice(0, 10)}:`, String(e?.stderr || e?.code || "error").slice(0, 160)));
  }
}

/**
 * A staff member asks. Returns what to tell them; pays straight away when no approval is needed.
 * v2: paid in `payIn` if given, else a currency named in the text ("$20 claude"), else the member's own.
 */
export async function ask(d: Deps, staffId: number, text: string, category?: Category, payIn?: string): Promise<Outcome> {
  const found = parseRequest(text);
  const parsed = found && category ? { ...found, category } : found;
  if (!parsed) return { ok: false, message: 'Tell me the amount and what it\'s for, e.g. "120 design assets".' };
  const s = getStaff(d, staffId);
  const b = getBusiness(d, s.business_id);
  if (!b.policy || !b.session_json) return { ok: false, message: "The agent isn't switched on for this group yet." };

  const raw = await d.readLimits(b.policy as Address, s.wallet as Address);
  const limits: Limits = {
    ...raw,
    perRequest: fromUnits(raw.perRequestUnits),
    dailyLeft: fromUnits(raw.dailyLeft),
    floatLeft: fromUnits(raw.floatLeft),
  };
  // v2 teams: the member is paid in their own currency; every limit is in USD₮, so price it first.
  const v2 = b.version === 2;
  // Change owed (from a receipt the owner settled, or an under-spent receipt) has to come back first.
  const owes = owedByCurrency(d.db, s.id)[0];
  if (owes) return { ok: false, message: `You owe ${money(owes.currency, owes.amount)} change from an earlier advance. Send it back first (Return button), or ask the owner to forgive it.` };
  const chosen = payIn && CURRENCIES[payIn] ? payIn : detectCurrency(text);
  const cur = v2 ? (chosen ?? s.currency ?? "USDT") : "cNGN";
  let costUsd = parsed.amount;
  let firm: FirmQuote | null = null;
  if (v2 && cur !== "USDT") {
    if (!d.quoteFor) return { ok: false, message: "Currency conversion isn't available right now. Try again shortly." };
    try {
      firm = await d.quoteFor(b.wallet as Address, currency(cur).address, units(cur, parsed.amount));
      costUsd = fromUnits(firm.takerPays);
    } catch (e: any) {
      console.error(`[ask] quote failed:`, String(e?.message ?? e).slice(0, 1200));
      const msg = String(e?.message);
      return {
        ok: false,
        message: /minimum/i.test(msg)
          ? "That's below the smallest amount the exchange will convert (about $1). Ask for a little more."
          : /insufficient_funds/.test(msg)
            ? "The group float doesn't have enough USD₮ for that right now. Ask for less, or ask the owner to top it up."
            : "I couldn't get an exchange price just now. Try again in a minute.",
      };
    }
  }
  const verdict = v2 ? check(costUsd, limits, b.approval_over, (n) => money("USDT", n)) : check(parsed.amount, limits, b.approval_over);
  if (!verdict.ok) {
    // Members ask in their own currency but limits are in dollars: show the conversion that decided it.
    const conv = v2 && cur !== "USDT" ? ` (${money(cur, parsed.amount)} ≈ ${money("USDT", Math.round(costUsd * 100) / 100)} right now.)` : "";
    return { ok: false, message: verdict.reason + conv };
  }

  const created = now();
  const status = verdict.needsOwner ? "pending_approval" : "approved";
  const info = d.db
    .prepare(
      "INSERT INTO requests (business_id, staff_id, amount, purpose, category, status, onchain_id, memo, created_at, currency, usd_cost) VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?)",
    )
    .run(b.id, s.id, parsed.amount, parsed.purpose, parsed.category, status, tempId(), created, v2 ? cur : null, v2 ? costUsd : null);
  const id = Number(info.lastInsertRowid);
  // The price the limits were checked against is the one we pay with, while it's still valid:
  // one quote per request (Textile holds the float's dollars for each quote it gives).
  if (firm) heldQuotes.set(id, firm);
  d.db
    .prepare("UPDATE requests SET onchain_id = ?, memo = ? WHERE id = ?")
    .run(onchainId(b.wallet, id, created), memoHash(s.wallet, parsed.amount, parsed.purpose, parsed.category), id);

  if (verdict.needsOwner) {
    const what = v2 ? `${money(cur, parsed.amount)} (≈ ${money("USDT", costUsd)})` : `₦${fmt(parsed.amount)}`;
    const over = v2 ? money("USDT", b.approval_over) : `₦${fmt(b.approval_over)}`;
    return { ok: true, message: `${what} for ${parsed.purpose} is above ${over}, so I've asked the owner.`, request: getRequest(d, id) };
  }
  return pay(d, id);
}

export async function decide(d: Deps, requestId: number, approve: boolean): Promise<Outcome> {
  const r = getRequest(d, requestId);
  if (!r || r.status !== "pending_approval") return { ok: false, message: "That request isn't waiting for a decision." };
  if (!approve) {
    d.db.prepare("UPDATE requests SET status = 'rejected' WHERE id = ?").run(requestId);
    return { ok: true, message: "Declined.", request: getRequest(d, requestId) };
  }
  d.db.prepare("UPDATE requests SET status = 'approved' WHERE id = ?").run(requestId);
  return r.bill_json ? payBill(d, requestId) : pay(d, requestId);
}

/** What the owner reads when a payment fails: plain words, never a raw API error. */
export function plainReason(raw: string): string {
  if (/no_quote|no_liquidity|no_valid_quote|no_restricted_liquidity/i.test(raw)) return "No one on Textile could sell cNGN at that size just now. Try again in a few minutes, or with a smaller amount.";
  if (/expired/i.test(raw)) return "The exchange price expired before it could be used. Ask the staff member to send the request again.";
  if (/spend|cap|limit/i.test(raw) && /Altana|execute|session/i.test(raw)) return "The agent hit today's conversion limit you set. It resets at midnight UTC, or raise it on the owner page.";
  if (/revoked|expired session|not authorized|invalid key/i.test(raw)) return "The agent's key is no longer active. Switch the agent on again from the owner page.";
  if (/fetch failed|ECONN|timeout|ETIMEDOUT|503|502/i.test(raw)) return "A network service didn't answer. Nothing was paid; try again shortly.";
  return "Something went wrong and nothing was paid. The technical details are in the Imprest log.";
}

/** Tops up cNGN from the dollar float if needed, then pays through the policy contract. */
export async function pay(d: Deps, requestId: number): Promise<Outcome> {
  const r = getRequest(d, requestId)!;
  const b = getBusiness(d, r.business_id);
  if (b.version === 2) return payTeam(d, requestId);
  const s = getStaff(d, r.staff_id);
  const amount = toUnits(r.amount);
  try {
    const have = await d.cngnBalance(b.wallet as Address);
    if (have < amount) {
      // Buy what's missing plus a buffer, so not every request triggers a swap.
      const want = amount - have + toUnits(d.bufferNaira);
      let q: FirmQuote;
      try {
        q = await d.quote(b.wallet as Address, want);
      } catch (e: any) {
        // Textile has a minimum size per swap (about $1). Buy the minimum; the rest stays in the float.
        const min = String(e?.message ?? "").match(/below the RFQ minimum \((\d+) atomic/);
        if (!min) throw e;
        q = await d.quote(b.wallet as Address, BigInt(min[1]));
      }
      if (Date.now() >= q.expiresAt) throw new Error("Quote expired before we could use it");
      const cTx = await d.run(b, conversionCalls(q, TOKENS.USDT));
      await d.reportSwap(q, cTx);
      d.db.prepare("UPDATE requests SET convert_tx = ? WHERE id = ?").run(cTx, requestId);
      logTx(d, cTx, b.id, "convert", `${fromUnits(q.takerPays)} USDT -> ${fromUnits(q.buyAmount)} cNGN`, null);
    }
    const data = encodeFunctionData({
      abi: policyAbi,
      functionName: "disburse",
      args: [r.onchain_id as Hex, s.wallet as Address, amount, r.memo as Hex],
    });
    const tx = await d.run(b, [{ to: b.policy as Address, data, value: 0n }]);
    d.db.prepare("UPDATE requests SET status = 'paid', pay_tx = ?, paid_at = ? WHERE id = ?").run(tx, now(), requestId);
    logTx(d, tx, b.id, "disburse", `₦${r.amount} ${r.category}: ${r.purpose}`, s.wallet);
    return { ok: true, message: `Sent ₦${fmt(r.amount)} cNGN for ${r.purpose}. Send a photo of the receipt here when you have it.`, request: getRequest(d, requestId) };
  } catch (e: any) {
    const raw = String(e?.message ?? e);
    const short = raw.match(/"required":"(\d+)","available":"(\d+)"/);
    console.error(`[pay] request #${requestId} failed:`, raw.slice(0, 600));
    const note = short
      ? `The float is low: this needs ${(Number(short[1]) / 1e6).toFixed(2)} USD₮ but the wallet holds ${(Number(short[2]) / 1e6).toFixed(2)}. Top up USD₮ on Celo to ${b.wallet}`
      : plainReason(raw);
    d.db.prepare("UPDATE requests SET status = 'failed', note = ? WHERE id = ?").run(note, requestId);
    const staffMsg = short ? "The group float is low right now. I've asked the owner to top it up; try again soon." : "I couldn't send it just now. The owner has been told.";
    return { ok: false, message: staffMsg, request: getRequest(d, requestId) };
  }
}

/** Today's bills for this person and for the whole float: they skip the contract, so their caps are counted here. */
function billsToday(d: Deps, businessId: number, staffId: number) {
  const since = Math.floor(Date.now() / 86_400_000) * 86_400; // midnight UTC, same day boundary as the contract
  const q = "SELECT COALESCE(SUM(amount),0) AS n FROM requests WHERE bill_json IS NOT NULL AND status IN ('approved','pending_approval','retired') AND created_at >= ?";
  return {
    mine: (d.db.prepare(`${q} AND staff_id = ?`).get(since, staffId) as { n: number }).n,
    all: (d.db.prepare(`${q} AND business_id = ?`).get(since, businessId) as { n: number }).n,
  };
}

/**
 * A staff member asks for a bill (airtime, prepaid electricity). Same limits and owner approval as cash,
 * but nothing goes to the staff member: the float pays the biller, and AbaPay's confirmation is the receipt.
 */
export async function askBill(d: Deps, staffId: number, bill: Bill): Promise<Outcome> {
  if (!d.payBill) return { ok: false, message: "Bills aren't switched on for this business." };
  const s = getStaff(d, staffId);
  const b = getBusiness(d, s.business_id);
  if (!b.policy || !b.session_json) return { ok: false, message: "The agent isn't switched on for this group yet." };
  const raw = await d.readLimits(b.policy as Address, s.wallet as Address);
  const used = billsToday(d, b.id, s.id);
  const limits: Limits = {
    ...raw,
    openAdvances: 0, // a bill never becomes an open advance, so an unretired one doesn't block it
    perRequest: fromUnits(raw.perRequestUnits),
    dailyLeft: Math.max(0, fromUnits(raw.dailyLeft) - used.mine),
    floatLeft: Math.max(0, fromUnits(raw.floatLeft) - used.all),
  };
  const verdict = check(bill.amount, limits, b.approval_over);
  if (!verdict.ok) return { ok: false, message: verdict.reason };
  const purpose = describeBill(bill);
  const status = verdict.needsOwner ? "pending_approval" : "approved";
  const info = d.db
    .prepare("INSERT INTO requests (business_id, staff_id, amount, purpose, category, status, onchain_id, memo, bill_json, created_at) VALUES (?, ?, ?, ?, 'bills', ?, ?, '', ?, ?)")
    .run(b.id, s.id, bill.amount, purpose, status, tempId(), JSON.stringify(bill), now());
  const id = Number(info.lastInsertRowid);
  if (verdict.needsOwner) return { ok: true, message: `${purpose} is above ${limitMoney(b, b.approval_over)}, so I've asked the owner.`, request: getRequest(d, id) };
  return payBill(d, id);
}

/** Pays an approved bill. On success the request is closed at once: the biller's confirmation is the receipt. */
export async function payBill(d: Deps, requestId: number): Promise<Outcome> {
  const r = getRequest(d, requestId)!;
  const b = getBusiness(d, r.business_id);
  const bill = JSON.parse(r.bill_json!) as Bill;
  try {
    const res = await d.payBill!(b, bill);
    if (!res.ok) throw new Error(`AbaPay: ${res.status} ${res.message}`);
    const reading = { kind: "bill", amount: r.amount, payee: "AbaPay", message: res.message, token: res.token, abapayRef: res.requestId, date: new Date().toISOString().slice(0, 10) };
    const t = now();
    d.db
      .prepare("UPDATE requests SET status = 'retired', pay_tx = ?, paid_at = ?, retired_at = ?, receipt_amount = ?, receipt_reading = ?, receipt_ref = ? WHERE id = ?")
      .run(res.txHash, t, t, r.amount, JSON.stringify(reading), res.requestId ? `abapay:${res.requestId}` : null, requestId);
    if (res.txHash) logTx(d, res.txHash as Hex, b.id, "bill", r.purpose, null);
    const extra = res.token ? ` Your token: ${res.token}` : "";
    return { ok: true, message: `Paid: ${r.purpose}.${extra}`, request: getRequest(d, requestId) };
  } catch (e: any) {
    const raw = String(e?.message ?? e);
    console.error(`[bill] request #${requestId} failed:`, raw.slice(0, 600));
    const note = /no readable payment options|Deployment Paused|temporarily paused/i.test(raw)
      ? "AbaPay's service is offline right now, so nothing was paid. Try again later."
      : /spend_limit|spend cap/i.test(raw)
      ? "The agent hit today's USD₮ limit you set. It resets at midnight UTC, or raise it on the owner page."
      : /approval|checker/i.test(raw)
        ? "Bills aren't switched on for the store yet. Open the owner page and press Enable bills."
        : /AbaPay:/.test(raw)
          ? `AbaPay couldn't complete it: ${raw.replace(/^.*AbaPay:\s*/, "").slice(0, 160)}`
          : plainReason(raw);
    d.db.prepare("UPDATE requests SET status = 'failed', note = ? WHERE id = ?").run(note, requestId);
    const staffMsg = /offline/.test(note) ? "The bill service (AbaPay) is offline right now. Nothing was paid; try again later." : "I couldn't pay that bill just now. The owner has been told.";
    return { ok: false, message: staffMsg, request: getRequest(d, requestId) };
  }
}

/**
 * v2: pays a group member in their own currency through the group contract. For anything but USD₮
 * the float buys it on Textile (fresh quote, the float as taker, so Textile sees its own dollars)
 * inside one atomic batch: mark → approve → swap → reset approval → advance. The contract measures
 * the USD₮ the float really spent between mark and advance and counts it against every limit.
 */
/** Quotes taken when a request was checked, reused to pay it (request id → quote). */
const heldQuotes = new Map<number, FirmQuote>();

/** Group payouts go out one at a time per group, in the order members asked (see queue.ts). */
export function payTeam(d: Deps, requestId: number, opts: { closeWith?: Hex } = {}): Promise<Outcome> {
  const r = getRequest(d, requestId)!;
  return inLine(`pay:${r.business_id}`, () => payTeamNow(d, requestId, opts));
}

async function payTeamNow(d: Deps, requestId: number, opts: { closeWith?: Hex } = {}): Promise<Outcome> {
  const r = getRequest(d, requestId)!;
  const b = getBusiness(d, r.business_id);
  const s = getStaff(d, r.staff_id);
  const cur = r.currency ?? "USDT";
  const c = currency(cur);
  const amount = units(cur, r.amount);
  try {
    let q: FirmQuote | null = null;
    let maxUsd = amount;
    const team = b.policy as Address;
    const calls: { to: Address; data: Hex; value: bigint }[] = [];
    if (cur !== "USDT") {
      const held = heldQuotes.get(requestId);
      heldQuotes.delete(requestId);
      q = held && held.buyAmount === amount && held.expiresAt - Date.now() > 8_000 ? held : await d.quoteFor!(b.wallet as Address, c.address, amount);
      if (Date.now() >= q.expiresAt) throw new Error("Quote expired before we could use it");
      // The quote's price plus room for network fees paid in USD₮ inside the same batch.
      maxUsd = q.takerPays + q.takerPays / 50n + 50_000n;
      calls.push({ to: team, data: encodeFunctionData({ abi: teamAbi, functionName: "mark", args: [c.address] }), value: 0n });
      calls.push(...conversionCalls(q, TOKENS.USDT));
    }
    calls.push({ to: team, data: encodeFunctionData({ abi: teamAbi, functionName: "advance", args: [r.onchain_id as Hex, s.wallet as Address, c.address, amount, maxUsd, r.memo as Hex] }), value: 0n });
    // A pay-back is already spent (the member paid it out of pocket): close it in the same batch, against the same receipt.
    if (opts.closeWith) calls.push({ to: team, data: encodeFunctionData({ abi: teamAbi, functionName: "retire", args: [r.onchain_id as Hex, amount, opts.closeWith] }), value: 0n });
    const tx = await d.run(b, calls);
    if (q) await d.reportSwap(q, tx);
    const cost = q ? fromUnits(q.takerPays) : fromUnits(amount);
    d.db.prepare("UPDATE requests SET status = 'paid', pay_tx = ?, paid_at = ?, usd_cost = ? WHERE id = ?").run(tx, now(), cost, requestId);
    if (opts.closeWith) {
      d.db.prepare("UPDATE requests SET status = 'retired', retire_tx = ?, retired_at = ?, receipt_amount = ?, receipt_hash = ? WHERE id = ?").run(tx, now(), r.amount, opts.closeWith, requestId);
      logTx(d, tx, b.id, "disburse", `${money(cur, r.amount)} ${r.purpose} (paid back and closed in the same transaction)`, s.wallet);
      return { ok: true, message: `Sent ${money(cur, r.amount)} ${c.name}: ${r.purpose}.`, request: getRequest(d, requestId) };
    }
    logTx(d, tx, b.id, "disburse", `${money(cur, r.amount)} ${r.category}: ${r.purpose}`, s.wallet);
    return {
      ok: true,
      message: `Sent ${money(cur, r.amount)} ${c.name} for ${r.purpose}. When you've paid for it, send me that payment's transaction hash (or a photo of the receipt).`,
      request: getRequest(d, requestId),
    };
  } catch (e: any) {
    const raw = String(e?.message ?? e);
    console.error(`[pay v2] request #${requestId} failed:`, raw.slice(0, 1200));
    const short = raw.match(/"required":"(\d+)","available":"(\d+)"/);
    const note = /OverRequestCap|OverMemberDailyCap|OverTeamDailyCap/.test(raw)
      ? "The price moved and this now goes over a limit you set. Ask again for a little less, or raise the limit."
      : short || /transfer amount exceeds balance|TransferFailed/i.test(raw)
        ? `The float is low. Top up USD₮ on Celo to ${b.wallet}`
        : /ShortSwap|SwapFailed/.test(raw)
          ? "The exchange didn't deliver the quoted amount, so nothing was paid. Try again."
          : plainReason(raw);
    d.db.prepare("UPDATE requests SET status = 'failed', note = ? WHERE id = ?").run(note, requestId);
    return { ok: false, message: /float is low/.test(note) ? "The group float is low right now. I've told the owner; try again soon." : "I couldn't send it just now. The owner has been told.", request: getRequest(d, requestId) };
  }
}

/** Closes the staff member's open advance against a receipt. `spent` is what the receipt shows. */
const openAdvance = (d: Deps, staffId: number) =>
  d.db.prepare("SELECT * FROM requests WHERE staff_id = ? AND status IN ('paid','review') ORDER BY paid_at ASC LIMIT 1").get(staffId) as
    | PettyRequest
    | undefined;

/**
 * A staff member sends a receipt for their open advance. The receipt is read, checked against
 * the advance (and against the amount they typed, if any), then retired, refused, or sent to the owner.
 */
export async function submitReceipt(d: Deps, staffId: number, receipt: Uint8Array, receiptPath: string, claimed: number | null): Promise<Outcome> {
  const r = openAdvance(d, staffId);
  if (!r) return { ok: false, message: "You have no open advance to retire." };
  // The owner chose transaction proof only: a photo can't close an advance.
  if ((getBusiness(d, r.business_id) as any).proof === "hash")
    return { ok: false, message: "Your group asks for the payment's transaction hash as proof, not a photo. Pay the vendor from your wallet and send the hash here, or send the money back." };
  if (!d.readReceipt) {
    if (claimed == null) return { ok: false, message: "Add the amount on the receipt as the caption, e.g. 7500." };
    if (Math.abs(claimed - r.amount) > 0.005) return toOwner(d, r, receiptPath, claimed, "No receipt reader is running, so the owner checks it.");
    return retire(d, staffId, receipt, claimed, receiptPath);
  }
  const reading = await d.readReceipt(receipt);
  const { text, ...stored } = reading;
  // One receipt, one advance: refuse a receipt whose reference (or text) was already used anywhere.
  const ref = referenceIn(text) ?? fingerprint(text);
  if (ref) {
    const used = d.db.prepare("SELECT id FROM requests WHERE receipt_ref = ? AND id != ?").get(ref, r.id);
    if (used) return { ok: false, message: "That receipt has already been used to retire another advance.", request: getRequest(d, r.id) };
  }
  d.db.prepare("UPDATE requests SET receipt_reading = ?, receipt_path = ?, receipt_ref = ? WHERE id = ?").run(JSON.stringify(stored), receiptPath, ref, r.id);
  const verdict = judge(reading, { amount: r.amount, paidAt: r.paid_at ?? r.created_at }, claimed, text, (n) => reqMoney(r, n));
  if (verdict.action === "reject") return { ok: false, message: verdict.message, request: getRequest(d, r.id) };
  if (verdict.action === "review") return toOwner(d, r, receiptPath, verdict.spent, verdict.reason);
  return retire(d, staffId, receipt, verdict.spent, receiptPath, r.id);
}

/** Puts a receipt in front of the owner (with what the member says they spent) and tells the member so. */
function toOwner(d: Deps, r: PettyRequest, receiptPath: string, spent: number | null, reason: string): Outcome {
  d.db.prepare("UPDATE requests SET status = 'review', review_reason = ?, receipt_amount = ?, receipt_path = COALESCE(NULLIF(?, ''), receipt_path) WHERE id = ?").run(reason, spent, receiptPath, r.id);
  const said = spent != null ? ` for ${reqMoney(r, spent)}` : "";
  return { ok: true, message: `Got your receipt${said}. I've sent it to the owner to check; you'll hear back here.`, request: getRequest(d, r.id) };
}

/**
 * The owner settles a receipt the agent sent them. Reject: the advance stays open (counted, for the record).
 * Accept at `spent` (default: what the member said):
 *  - less than the advance: the rest is change the member owes (`remainder: "owe"`, the default), or the
 *    owner forgives it (`"forgive"`); either way the chain records what was really spent.
 *  - more than the advance: the advance closes as fully spent and the extra is owed to the member, paid back
 *    with payBack().
 */
export async function decideReceipt(d: Deps, requestId: number, accept: boolean, opts: { spent?: number; remainder?: "owe" | "forgive" } = {}): Promise<Outcome> {
  const r = getRequest(d, requestId);
  if (!r || r.status !== "review") return { ok: false, message: "That receipt isn't waiting for a decision." };
  const record = (decision: string, spent: number | null, settle: string | null, amount: number | null, note: string | null = null) =>
    d.db.prepare("INSERT INTO receipt_decisions (business_id, request_id, decision, spent, settle, settle_amount, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(r.business_id, r.id, decision, spent, settle, amount, note, now());
  if (!accept) {
    d.db.prepare("UPDATE requests SET status = 'paid', review_reason = NULL, receipt_amount = NULL, rejections = COALESCE(rejections, 0) + 1 WHERE id = ?").run(requestId);
    record("rejected", r.receipt_amount, null, null, r.review_reason);
    return { ok: true, message: "Receipt rejected. The advance stays open.", request: getRequest(d, requestId) };
  }
  const spent = Math.round((opts.spent ?? r.receipt_amount ?? NaN) * 100) / 100;
  if (!(spent >= 0)) return { ok: false, message: "Say how much the receipt is for." };
  const bytes = new TextEncoder().encode(`${r.receipt_reading ?? ""}|${r.receipt_path ?? ""}|${r.id}`);
  if (spent > r.amount + 0.005) {
    // Over-spend: the advance is fully spent on chain; the extra is owed to the member.
    const over = Math.round((spent - r.amount) * 100) / 100;
    const out = await retire(d, r.staff_id, bytes, r.amount, r.receipt_path ?? "", r.id);
    if (!out.ok) return out;
    d.db.prepare("UPDATE requests SET settle = 'owed_to_member', settle_amount = ?, receipt_claimed = ? WHERE id = ?").run(over, spent, r.id);
    if (out.request?.retire_tx) d.db.prepare("UPDATE txlog SET detail = ? WHERE hash = ?").run(`${reqMoney(r, spent)} receipt for a ${reqMoney(r, r.amount)} advance, accepted by the owner: ${reqMoney(r, over)} owed to the member`, out.request.retire_tx);
    record("accepted", spent, "owed_to_member", over);
    return { ...out, message: `Accepted. The ${reqMoney(r, r.amount)} advance is closed and the group owes ${reqMoney(r, over)} back.`, request: getRequest(d, r.id) };
  }
  const out = await retire(d, r.staff_id, bytes, spent, r.receipt_path ?? "", r.id);
  if (!out.ok) return out;
  const rest = Math.round((r.amount - spent) * 100) / 100;
  if (rest > 0) {
    const forgive = opts.remainder === "forgive";
    d.db.prepare("UPDATE requests SET settle = ?, settle_amount = ? WHERE id = ?").run(forgive ? "forgiven" : "owed", rest, r.id);
    if (forgive) d.db.prepare("INSERT INTO change_forgiven (business_id, staff_id, currency, amount, request_id, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(r.business_id, r.staff_id, getBusiness(d, r.business_id).version === 2 ? (r.currency ?? "USDT") : null, rest, r.id, now());
    if (out.request?.retire_tx)
      d.db.prepare("UPDATE txlog SET detail = ? WHERE hash = ?").run(`${reqMoney(r, spent)} of ${reqMoney(r, r.amount)}, accepted by the owner: ${reqMoney(r, rest)} ${forgive ? "forgiven" : "owed back by the member"}`, out.request.retire_tx);
    record("accepted", spent, forgive ? "forgiven" : "owed", rest);
    return { ...out, message: forgive ? `Accepted at ${reqMoney(r, spent)}. The ${reqMoney(r, rest)} left over is forgiven; nothing is owed.` : `Accepted at ${reqMoney(r, spent)}. ${reqMoney(r, rest)} change is owed back to the group.`, request: getRequest(d, r.id) };
  }
  record("accepted", spent, null, null);
  return { ...out, message: `Accepted. The ${reqMoney(r, r.amount)} advance is closed.`, request: getRequest(d, r.id) };
}

/** The owner writes off change a member owes (all of it, or one currency's). Returns what was forgiven. */
export function forgiveChange(d: Deps, staffId: number, code?: string): { currency: string; amount: number }[] {
  const s = getStaff(d, staffId);
  const v2 = getBusiness(d, s.business_id).version === 2;
  const owed = owedByCurrency(d.db, staffId).filter((o) => !code || o.currency === code);
  for (const o of owed)
    d.db.prepare("INSERT INTO change_forgiven (business_id, staff_id, currency, amount, request_id, created_at) VALUES (?, ?, ?, ?, NULL, ?)").run(s.business_id, staffId, v2 ? o.currency : null, o.amount, now());
  return owed;
}

/**
 * Pays a member back what an over-spent receipt left the group owing them: a payout through the group contract,
 * inside their limits, closed in the same batch against the same receipt (so it never sits as an open advance).
 */
export async function payBack(d: Deps, requestId: number): Promise<Outcome> {
  const orig = getRequest(d, requestId);
  if (!orig || orig.settle !== "owed_to_member" || orig.paid_back_by || !(orig.settle_amount! > 0)) return { ok: false, message: "Nothing is owed to the member on that one." };
  const b = getBusiness(d, orig.business_id);
  if (b.version !== 2 || !b.policy || !b.session_json) return { ok: false, message: "Paying members back needs a group with the agent switched on." };
  const s = getStaff(d, orig.staff_id);
  const limits = await d.readLimits(b.policy as Address, s.wallet as Address);
  if (limits && limits.openAdvances >= limits.maxOpen) return { ok: false, message: `${s.name} has an advance open. Pay them back once it's closed.` };
  const cur = orig.currency ?? "USDT";
  const amount = orig.settle_amount!;
  const memo = keccak256(toHex(`payback:${orig.id}`));
  const info = d.db
    .prepare("INSERT INTO requests (business_id, staff_id, amount, purpose, category, status, onchain_id, memo, created_at, currency, pays_back) VALUES (?, ?, ?, ?, ?, 'approved', ?, ?, ?, ?, ?)")
    .run(b.id, s.id, amount, `Paid back: over-spend on ${orig.purpose}`, orig.category, keccak256(toHex(`payback:${orig.id}:${Date.now()}`)), memo, now(), cur, orig.id);
  const id = Number(info.lastInsertRowid);
  const out = await payTeam(d, id, { closeWith: (orig.receipt_hash ?? keccak256(toHex(`receipt:${orig.id}`))) as Hex });
  if (!out.ok) return out;
  d.db.prepare("UPDATE requests SET paid_back_by = ? WHERE id = ?").run(id, orig.id);
  return { ...out, message: `Paid ${s.name} back ${reqMoney(orig, amount)} for the over-spend on ${orig.purpose}.`, request: getRequest(d, id) };
}

export async function retire(d: Deps, staffId: number, receipt: Uint8Array, spent: number, receiptPath: string, requestId?: number): Promise<Outcome> {
  const r = (requestId != null ? getRequest(d, requestId) : openAdvance(d, staffId)) as PettyRequest | undefined;
  if (!r) return { ok: false, message: "You have no open advance to retire." };
  if (spent > r.amount) return { ok: false, message: `The receipt shows more than the ${reqMoney(r, r.amount)} advance. Send the right amount.` };
  const b = getBusiness(d, r.business_id);
  const receiptHash = keccak256(concat([keccak256(receipt), toHex(`:${spent}`)]));
  // Same retire(bytes32,uint128,bytes32) on v1 and v2; v2 counts in the advance's own currency.
  const spentUnits = b.version === 2 ? units(r.currency ?? "USDT", spent) : toUnits(spent);
  const data = encodeFunctionData({ abi: policyAbi, functionName: "retire", args: [r.onchain_id as Hex, spentUnits, receiptHash] });
  const tx = await d.run(b, [{ to: b.policy as Address, data, value: 0n }]);
  d.db
    .prepare("UPDATE requests SET status = 'retired', receipt_path = ?, receipt_amount = ?, receipt_hash = ?, retire_tx = ?, retired_at = ? WHERE id = ?")
    .run(receiptPath, spent, receiptHash, tx, now(), r.id);
  logTx(d, tx, b.id, "retire", `${reqMoney(r, spent)} of ${reqMoney(r, r.amount)}`, null);
  const change = r.amount - spent;
  return {
    ok: true,
    message: change > 0 ? `Retired. Please return ${reqMoney(r, change)} change to the float.` : "Retired. Thank you.",
    request: getRequest(d, r.id),
  };
}

/**
 * Retire with a transaction hash: the member paid the vendor onchain in their advance's currency. The chain itself
 * proves who paid, whom, how much and when, so no photo is needed.
 */
export async function retireWithTx(d: Deps, staffId: number, hash: Hex): Promise<Outcome> {
  const r = openAdvance(d, staffId);
  if (!r) return { ok: false, message: "You have no open advance to retire." };
  if (!d.readTransfers) return { ok: false, message: "Retiring with a transaction isn't available here." };
  const ref = `tx:${hash.toLowerCase()}`;
  if (d.db.prepare("SELECT id FROM requests WHERE receipt_ref = ?").get(ref)) return { ok: false, message: "That transaction has already been used to retire an advance." };
  const s = getStaff(d, staffId);
  const b = getBusiness(d, r.business_id);
  const cur = currency(b.version === 2 ? (r.currency ?? "USDT") : "cNGN");
  const { transfers, time, ok } = await d.readTransfers(hash, cur.address, cur.decimals);
  if (!ok) return { ok: false, message: "That transaction failed onchain." };
  const fromMe = transfers.filter((t) => t.from.toLowerCase() === s.wallet.toLowerCase());
  // Sent back to the group wallet = money returned; to anyone else (not the rules contract) = paid to a vendor.
  const back = fromMe.filter((t) => t.to.toLowerCase() === b.wallet.toLowerCase());
  const mine = fromMe.filter((t) => ![b.wallet, b.policy ?? ""].map((x) => x.toLowerCase()).includes(t.to.toLowerCase()));
  if (!mine.length && !back.length) return { ok: false, message: `I can't see a ${cur.name} payment from your wallet to a vendor in that transaction.` };
  // The owner chose photo receipts only: a payment hash can't close an advance (money sent back still can).
  if (mine.length && (b as any).proof === "photo")
    return { ok: false, message: `${b.name} asks for a photo of the receipt as proof, not a transaction. Send a photo of it here. (Sending unused money back with a transaction still works.)` };
  if (time < (r.paid_at ?? r.created_at)) return { ok: false, message: "That payment was made before this advance was paid." };
  const spent = Math.round(mine.reduce((n, t) => n + t.amount, 0) * 100) / 100;
  const returned = Math.round(back.reduce((n, t) => n + t.amount, 0) * 100) / 100;
  if (spent > r.amount) return { ok: false, message: `That payment is ${reqMoney(r, spent)}, more than your ${reqMoney(r, r.amount)} advance.` };
  // Only money sent back and nothing spent: that has to be the whole advance. Part of it needs proof of the
  // rest (a receipt), and then whatever's left is change, returned the usual way.
  if (!mine.length && returned + 0.005 < r.amount) {
    return {
      ok: false,
      message: `That sends back ${reqMoney(r, returned)} of your ${reqMoney(r, r.amount)} advance. If you spent the rest, send its receipt or payment first; what's left is then change, and this return counts toward it.`,
    };
  }
  const kind = mine.length ? "onchain" : "returned";
  d.db
    .prepare("UPDATE requests SET receipt_ref = ?, receipt_reading = ? WHERE id = ?")
    .run(ref, JSON.stringify({ amount: spent, kind, payee: mine[0]?.to ?? b.wallet, returned, date: new Date(time * 1000).toISOString().slice(0, 10) }), r.id);
  const out = await retire(d, staffId, new TextEncoder().encode(ref), spent, "", r.id);
  if (!out.ok || !back.length) return out;
  // The money sent back is change returned (it may also settle change owed from earlier advances in this currency).
  recordReturns(d.db, b, s, hash, back, b.version === 2 ? (r.currency ?? "USDT") : null);
  // The public proof page reads this: a returned advance isn't "proof for ₦0".
  if (!mine.length && out.request?.retire_tx) d.db.prepare("UPDATE txlog SET detail = ? WHERE hash = ?").run(`${reqMoney(r, r.amount)} returned in full`, out.request.retire_tx);
  if (b.version === 2 && (r.currency ?? "USDT") !== "USDT" && d.sweep) void d.sweep(b).catch(() => {});
  return {
    ...out,
    message: mine.length
      ? `Retired: ${reqMoney(r, spent)} spent and ${reqMoney(r, returned)} sent back to the group. Thank you.`
      : `Returned in full: ${reqMoney(r, returned)} is back with the group, and the advance is closed. Thank you.`,
  };
}

/** How many units of `cur` one USD₮ buys right now, from a Textile quote; cached two minutes per currency. */
const rateCache = new Map<string, { perUsd: number; at: number }>();
export async function indicativeRate(d: Deps, taker: Address, cur: string): Promise<number | null> {
  if (cur === "USDT") return 1;
  const hit = rateCache.get(cur);
  if (hit && Date.now() - hit.at < 120_000) return hit.perUsd;
  if (!d.quoteFor) return null;
  const probe = (PRESETS[cur] ?? [100])[2] ?? 100;
  try {
    const q = await d.quoteFor(taker, currency(cur).address, units(cur, probe));
    const perUsd = probe / fromUnits(q.takerPays);
    rateCache.set(cur, { perUsd, at: Date.now() });
    return perUsd;
  } catch (e: any) {
    // Textile prices the trade even when it refuses for funds: "required" is the USD₮ it would cost.
    const req = String(e?.message ?? "").match(/"required":"(\d+)"/)?.[1];
    if (!req) return null;
    const perUsd = probe / fromUnits(BigInt(req));
    rateCache.set(cur, { perUsd, at: Date.now() });
    return perUsd;
  }
}
