import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeFunctionData, type Hex } from "viem";
import { openDb, now } from "../src/db.js";
import { owedByCurrency, changeOwed } from "../src/onchain.js";
import { forgiveChange, payBack, ask, askBill, decide, retire, submitReceipt, decideReceipt, plainReason, retireWithTx, type Deps } from "../src/engine.js";
import { policyAbi, teamAbi, TEXTILE_REACTOR } from "../src/chain.js";
import type { Call } from "../src/textile.js";

const N = (n: number) => BigInt(n) * 1_000_000n;

function world(opts: { balance?: bigint; open?: number } = {}) {
  const db = openDb("/tmp", ":memory:");
  db.prepare("INSERT INTO businesses (name, wallet, policy, session_json, approval_over, owner_token, created_at) VALUES (?, ?, ?, '{}', 10000, 'ADE1', ?)").run(
    "Ade Stores",
    "0x00000000000000000000000000000000000000b1",
    "0x00000000000000000000000000000000000000c1",
    now(),
  );
  db.prepare("INSERT INTO staff (business_id, name, tg_id, wallet, per_request, daily, invite_token) VALUES (1, 'Tunde', '42', '0x00000000000000000000000000000000000000a1', 20000, 30000, 'inv1')").run();
  const batches: Call[][] = [];
  let balance = opts.balance ?? N(100_000);
  let tx = 0;
  const deps: Deps = {
    db,
    bufferNaira: 20000,
    readLimits: async () => ({ active: true, openAdvances: opts.open ?? 0, maxOpen: 1, perRequestUnits: N(20000), dailyLeft: N(30000), floatLeft: N(100000) }),
    cngnBalance: async () => balance,
    quote: async (_t, want) => ({ rfqId: "r", claimToken: "c", takerPays: 1n, buyAmount: want, rateRay: 0n, expiresAt: Date.now() + 30000, reactor: TEXTILE_REACTOR, swap: { to: TEXTILE_REACTOR, data: "0xabcd", value: 0n } }),
    reportSwap: async () => {},
    run: async (_b, calls) => {
      batches.push(calls);
      return `0x${(++tx).toString(16).padStart(64, "0")}` as Hex;
    },
  };
  return { deps, batches, setBalance: (b: bigint) => (balance = b) };
}

test("small request pays straight away through the policy", async () => {
  const { deps, batches } = world();
  const out = await ask(deps, 1, "8000 diesel for gen");
  assert.equal(out.ok, true);
  assert.equal(out.request?.status, "paid");
  assert.equal(batches.length, 1);
  const call = decodeFunctionData({ abi: policyAbi, data: batches[0][0].data });
  assert.equal(call.functionName, "disburse");
  assert.equal(call.args[2], N(8000));
});

test("large request waits for the owner, then pays", async () => {
  const { deps, batches } = world();
  const out = await ask(deps, 1, "15000 printer repair");
  assert.equal(out.request?.status, "pending_approval");
  assert.equal(batches.length, 0);
  const paid = await decide(deps, out.request!.id, true);
  assert.equal(paid.request?.status, "paid");
});

test("declined requests never pay", async () => {
  const { deps, batches } = world();
  const out = await ask(deps, 1, "15000 printer repair");
  await decide(deps, out.request!.id, false);
  assert.equal(batches.length, 0);
});

test("buys cNGN on Textile first when the float is short, with a buffer", async () => {
  const { deps, batches } = world({ balance: N(1000) });
  const out = await ask(deps, 1, "8000 diesel");
  assert.equal(out.request?.status, "paid");
  assert.equal(batches.length, 2);
  assert.equal(batches[0].length, 3); // approve, swap, reset
  assert.equal(batches[0][1].to, TEXTILE_REACTOR);
  assert.ok(out.request?.convert_tx);
});

test("staff with an open advance are told to retire it first", async () => {
  const { deps } = world({ open: 1 });
  const out = await ask(deps, 1, "2000 transport");
  assert.equal(out.ok, false);
  assert.match(out.message, /retire/);
});

test("retiring with a receipt closes the advance and reports change", async () => {
  const { deps, batches } = world();
  await ask(deps, 1, "8000 diesel");
  const out = await retire(deps, 1, new TextEncoder().encode("photo-bytes"), 7500, "receipts/1.jpg");
  assert.equal(out.request?.status, "retired");
  assert.match(out.message, /₦500 change/);
  const call = decodeFunctionData({ abi: policyAbi, data: batches[1][0].data });
  assert.equal(call.functionName, "retire");
  assert.equal(call.args[1], N(7500));
});

test("a receipt above the advance is refused", async () => {
  const { deps } = world();
  await ask(deps, 1, "8000 diesel");
  const out = await retire(deps, 1, new Uint8Array([1]), 9000, "r.jpg");
  assert.equal(out.ok, false);
});

const fakeReader = (text: string, amount: number | null, kind: "receipt" | "transfer" | "other" = "receipt") => async () => ({
  amount, date: new Date().toISOString().slice(0, 10), payee: null, kind, source: "llm" as const, text,
});

test("a read receipt for exactly the advance retires; the same receipt can't be used twice", async () => {
  const { deps } = world();
  deps.readReceipt = fakeReader("ABC FILLING STATION Bodija Ibadan\n28/11/2026\nTransaction Ref: ABC12345\nTOTAL PAID 2000 thank you", 2000);
  await ask(deps, 1, "2000 diesel");
  const ok = await submitReceipt(deps, 1, new Uint8Array([1]), "r1.jpg", null);
  assert.equal(ok.request?.status, "retired");
  await ask(deps, 1, "2000 diesel again");
  const again = await submitReceipt(deps, 1, new Uint8Array([2]), "r2.jpg", null);
  assert.equal(again.ok, false);
  assert.match(again.message, /already been used/);
});

test("a receipt that doesn't match what the member typed goes to the owner; the member is never refused over our reading", async () => {
  const { deps } = world();
  deps.readReceipt = fakeReader("You sent ₦27,300 to DANIEL", 27300, "transfer");
  await ask(deps, 1, "2000 transport");
  const out = await submitReceipt(deps, 1, new Uint8Array([1]), "r.jpg", 1500);
  assert.equal(out.ok, true);
  assert.equal(out.request?.status, "review");
  assert.equal(out.request?.receipt_amount, 1500); // the owner is asked about what the member said
  assert.match(out.request!.review_reason!, /I read ₦27,300 on it; they say ₦1,500/);
  assert.match(out.message, /sent it to the owner/);
});

test("an unreadable receipt goes to the owner, who can accept it", async () => {
  const { deps } = world();
  deps.readReceipt = fakeReader("blurry", null);
  await ask(deps, 1, "2000 transport");
  const out = await submitReceipt(deps, 1, new Uint8Array([1]), "r.jpg", 1500);
  assert.equal(out.request?.status, "review");
  const done = await decideReceipt(deps, out.request!.id, true);
  assert.equal(done.request?.status, "retired");
  assert.equal(done.request?.receipt_amount, 1500);
});

test("owners never see raw API errors", () => {
  assert.match(plainReason('Textile 400: {"code":"no_quote"}'), /No one on Textile/);
  assert.match(plainReason("Altana execute FAILED (code 300) spend cap"), /conversion limit/);
  assert.match(plainReason("weird {json} blob"), /nothing was paid/);
  assert.doesNotMatch(plainReason('{"code":"x"}'), /[{}]/);
});

test("a request below Textile's minimum swap buys the minimum and pays", async () => {
  const { deps, batches } = world({ balance: 0n });
  const wanted: bigint[] = [];
  deps.bufferNaira = 0;
  deps.quote = async (_t, want) => {
    wanted.push(want);
    if (want < 1441028000n) throw new Error('Textile 400: {"message":"buyAmount is below the RFQ minimum (1441028000 atomic units)"}');
    return { rfqId: "r", claimToken: "c", takerPays: 1n, buyAmount: want, rateRay: 0n, expiresAt: Date.now() + 30000, reactor: TEXTILE_REACTOR, swap: { to: TEXTILE_REACTOR, data: "0xabcd", value: 0n } };
  };
  const out = await ask(deps, 1, "200 x402 test");
  assert.equal(out.request?.status, "paid");
  assert.deepEqual(wanted, [200_000_000n, 1441028000n]);
  assert.equal(batches.length, 2);
});

test("retire with a cNGN transaction: onchain proof, used once", async () => {
  const { deps } = world();
  const staffW = "0x00000000000000000000000000000000000000a1", vendor = "0x00000000000000000000000000000000000000ee";
  deps.readTransfers = async () => ({ ok: true, time: Math.floor(Date.now() / 1000) + 5, transfers: [{ from: staffW, to: vendor, amount: 1800 }] });
  await ask(deps, 1, "2000 diesel");
  const out = await retireWithTx(deps, 1, "0x" + "12".repeat(32) as any);
  assert.equal(out.request?.status, "retired");
  assert.equal(out.request?.receipt_amount, 1800);
  await ask(deps, 1, "2000 diesel again");
  const again = await retireWithTx(deps, 1, "0x" + "12".repeat(32) as any);
  assert.equal(again.ok, false);
});

test("sending only part of the advance back (nothing spent) isn't proof: it can't retire", async () => {
  const { deps } = world();
  deps.readTransfers = async () => ({ ok: true, time: Math.floor(Date.now() / 1000) + 5, transfers: [{ from: "0x00000000000000000000000000000000000000a1", to: "0x00000000000000000000000000000000000000b1", amount: 1800 }] });
  await ask(deps, 1, "2000 diesel");
  assert.equal((await retireWithTx(deps, 1, "0x" + "34".repeat(32) as any)).ok, false);
});

test("a bill is paid to the biller and closed at once, with the meter token", async () => {
  const { deps, batches } = world({ open: 1 }); // an open cash advance doesn't block a bill
  const paid: any[] = [];
  deps.payBill = async (_b, bill) => (paid.push(bill), { ok: true, status: "SUCCESS", message: "ok", requestId: "ab1", txHash: `0x${"9".repeat(64)}`, token: "1234-5678", raw: {} });
  const out = await askBill(deps, 1, { kind: "electricity", serviceID: "ikeja-electric", amount: 5000, meter: "45012345678" });
  assert.equal(out.ok, true);
  assert.equal(out.request?.status, "retired");
  assert.match(out.message, /1234-5678/);
  assert.equal(paid.length, 1);
  assert.equal(batches.length, 0); // nothing went through the cash contract
});

test("a large bill waits for the owner; bills count against today's limit", async () => {
  const { deps } = world();
  let calls = 0;
  deps.payBill = async () => (calls++, { ok: true, status: "SUCCESS", message: "ok", requestId: null, txHash: null, token: null, raw: {} });
  const big = await askBill(deps, 1, { kind: "airtime", serviceID: "mtn", amount: 12000, phone: "08031234567" });
  assert.equal(big.request?.status, "pending_approval");
  assert.equal(calls, 0);
  assert.equal((await decide(deps, big.request!.id, true)).request?.status, "retired");
  const over = await askBill(deps, 1, { kind: "airtime", serviceID: "mtn", amount: 19000, phone: "08031234567" });
  assert.equal(over.ok, false); // 30,000 a day, 12,000 already spent on bills
});

test("a failed bill gives the owner a plain reason", async () => {
  const { deps } = world();
  deps.payBill = async () => ({ ok: false, status: "FAILED", message: "Invalid meter number", requestId: null, txHash: null, token: null, raw: {} });
  const out = await askBill(deps, 1, { kind: "electricity", serviceID: "eko-electric", amount: 2000, meter: "45012345678" });
  assert.equal(out.request?.status, "failed");
  assert.match(out.request?.note ?? "", /Invalid meter number/);
});

test("two bills in a row don't collide on the request id (and old blank ids are repaired)", async () => {
  const { deps } = world();
  deps.db.prepare("INSERT INTO requests (business_id, staff_id, amount, purpose, category, status, onchain_id, memo, created_at) VALUES (1, 1, 100, 'old', 'bills', 'failed', '', '', 1)").run();
  deps.payBill = async () => ({ ok: true, status: "SUCCESS", message: "ok", requestId: null, txHash: null, token: null, raw: {} });
  const a = await askBill(deps, 1, { kind: "airtime", serviceID: "mtn", amount: 100, phone: "08031234567" });
  const b = await askBill(deps, 1, { kind: "airtime", serviceID: "mtn", amount: 100, phone: "08031234567" });
  assert.equal(a.ok && b.ok, true);
  const cash = await ask(deps, 1, "500 transport");
  assert.equal(cash.ok, true);
});

test("v2 team: member is paid in their own currency through the team contract, limits priced in USD₮", async () => {
  const { deps, batches } = world();
  deps.db.prepare("UPDATE businesses SET version = 2, approval_over = 50").run();
  deps.db.prepare("UPDATE staff SET currency = 'cNGN'").run();
  // limits in USD₮ for v2: $20 a request, $30 a day
  deps.readLimits = async () => ({ active: true, openAdvances: 0, maxOpen: 1, perRequestUnits: N(20), dailyLeft: N(30), floatLeft: N(100) });
  const asked: bigint[] = [];
  const takers: string[] = [];
  deps.quoteFor = async (taker, _token, buy) => (asked.push(buy), takers.push(taker), { rfqId: "r", claimToken: "c", takerPays: N(6), buyAmount: buy, rateRay: 0n, expiresAt: Date.now() + 30000, reactor: TEXTILE_REACTOR, swap: { to: TEXTILE_REACTOR, data: "0xabcd", value: 0n } });
  const out = await ask(deps, 1, "8000 venue deposit");
  assert.equal(out.request?.status, "paid");
  assert.equal(asked[0], 8_000_000_000n); // ₦8,000 in cNGN base units
  assert.equal(asked.length, 1); // one quote per request: the checked price is the one paid
  // The float is the taker (Textile checks its own dollars), and one batch: mark, approve, swap, reset, advance.
  const biz = deps.db.prepare("SELECT wallet, policy FROM businesses").get() as { wallet: string; policy: string };
  assert.equal(takers[0], biz.wallet);
  const b = batches[0];
  assert.equal(b.length, 5);
  assert.equal(decodeFunctionData({ abi: teamAbi, data: b[0].data }).functionName, "mark");
  assert.equal(b[2].to, TEXTILE_REACTOR);
  const call = decodeFunctionData({ abi: teamAbi, data: b[4].data });
  assert.equal(call.functionName, "advance");
  assert.equal((call.args as any)[3], 8_000_000_000n); // amount
  assert.equal((call.args as any)[4], N(6) + N(6) / 50n + 50_000n); // maxUsd = the quote's price plus fee room
  assert.match(out.message, /Sent ₦8,000 cNGN/);
  assert.equal(out.request?.usd_cost, 6);
  // $25 worth is over the $20 per-request limit, said in dollars
  deps.quoteFor = async (_t, _k, buy) => ({ rfqId: "r", claimToken: "c", takerPays: N(25), buyAmount: buy, rateRay: 0n, expiresAt: Date.now() + 30000, reactor: TEXTILE_REACTOR, swap: { to: TEXTILE_REACTOR, data: "0xabcd", value: 0n } });
  deps.readLimits = async () => ({ active: true, openAdvances: 0, maxOpen: 2, perRequestUnits: N(20), dailyLeft: N(30), floatLeft: N(100) });
  const over = await ask(deps, 1, "35000 hotel");
  assert.equal(over.ok, false);
  assert.match(over.message, /\$20 per request/);
});

test("v2 team: a USD₮ member is paid straight from the float, no quote", async () => {
  const { deps, batches } = world();
  deps.db.prepare("UPDATE businesses SET version = 2").run();
  deps.db.prepare("UPDATE staff SET currency = 'USDT'").run();
  deps.readLimits = async () => ({ active: true, openAdvances: 0, maxOpen: 1, perRequestUnits: N(50), dailyLeft: N(50), floatLeft: N(100) });
  deps.quoteFor = async () => { throw new Error("should not quote"); };
  const out = await ask(deps, 1, "12 domain renewal");
  assert.equal(out.request?.status, "paid");
  const call = decodeFunctionData({ abi: teamAbi, data: batches[0][0].data });
  assert.equal(batches[0].length, 1);
  assert.equal(call.functionName, "advance");
  assert.equal((call.args as any)[3], N(12));
  assert.equal((call.args as any)[4], N(12));
});

test("the indicative rate still works when Textile refuses for funds (it says what it would cost)", async () => {
  const { indicativeRate } = await import("../src/engine.js");
  const d = { quoteFor: async () => { throw new Error('Textile 400: {"code":"invalid_request","details":{"reason":"insufficient_funds","required":"17820000"}}'); } } as any;
  const r = await indicativeRate(d, "0x0000000000000000000000000000000000000001", "wBRL");
  assert.ok(r != null && Math.abs(r - 100 / 17.82) < 1e-9);
});

// ---------------------------------------------------------------- per-request currency (#5)

/** A v2 team whose member is paid in naira by default; quotes price ₦1,450 at $1. */
function team(opts: { maxOpen?: number } = {}) {
  const w = world();
  const { deps } = w;
  deps.db.prepare("UPDATE businesses SET version = 2, approval_over = 50").run();
  deps.db.prepare("UPDATE staff SET currency = 'cNGN'").run();
  deps.readLimits = async () => ({ active: true, openAdvances: 0, maxOpen: opts.maxOpen ?? 3, perRequestUnits: N(50), dailyLeft: N(100), floatLeft: N(200) });
  const quoted: { token: string; buy: bigint }[] = [];
  deps.quoteFor = async (_t, token, buy) => (quoted.push({ token, buy }), { rfqId: "r", claimToken: "c", takerPays: N(5), buyAmount: buy, rateRay: 0n, expiresAt: Date.now() + 30000, reactor: TEXTILE_REACTOR, swap: { to: TEXTILE_REACTOR, data: "0xabcd", value: 0n } });
  return { ...w, quoted };
}

test("v2: a member can pick another currency for one request; their own stays the default", async () => {
  const { deps, batches, quoted } = team();
  const usd = await ask(deps, 1, "20 claude subscription", undefined, "USDT");
  assert.equal(usd.request?.status, "paid");
  assert.equal(usd.request?.currency, "USDT");
  assert.equal(quoted.length, 0); // USD₮ is paid straight from the float
  assert.equal((decodeFunctionData({ abi: teamAbi, data: batches[0][0].data }).args as any)[2], "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e");
  const ngn = await ask(deps, 1, "5000 team lunch");
  assert.equal(ngn.request?.currency, "cNGN");
  assert.equal(quoted[0].buy, 5_000_000_000n);
  const brl = await ask(deps, 1, "50 design assets", undefined, "wBRL");
  assert.equal(brl.request?.currency, "wBRL");
  assert.equal(quoted[1].token, "0xD76f5Faf6888e24D9F04Bf92a0c8B921FE4390e0");
  assert.equal(quoted[1].buy, 50n * 10n ** 18n);
});

test("v2: a currency typed in the request is used ($20 from a naira member is dollars, not ₦20)", async () => {
  const { deps } = team();
  const out = await ask(deps, 1, "$20 claude subscription");
  assert.equal(out.request?.currency, "USDT");
  assert.equal(out.request?.amount, 20);
  assert.equal(out.request?.purpose, "claude subscription");
  const r = await ask(deps, 1, "R$50 lunch");
  assert.equal(r.request?.currency, "wBRL");
  // v1 stores stay in naira whatever is typed
  deps.db.prepare("UPDATE businesses SET version = 1").run();
  deps.readLimits = async () => ({ active: true, openAdvances: 0, maxOpen: 3, perRequestUnits: N(20000), dailyLeft: N(30000), floatLeft: N(100000) });
  const v1 = await ask(deps, 1, "$2000 diesel");
  assert.equal(v1.request?.currency ?? null, null);
});

test("v2: change is owed in the currency of the advance it came from, and blocks new requests until settled", async () => {
  const { deps } = team();
  const a = await ask(deps, 1, "20 hosting", undefined, "USDT");
  await retire(deps, 1, new Uint8Array([1]), 18.5, "", a.request!.id);
  assert.deepEqual(owedByCurrency(deps.db, 1), [{ currency: "USDT", amount: 1.5 }]);
  const blocked = await ask(deps, 1, "5000 lunch");
  assert.equal(blocked.ok, false);
  assert.match(blocked.message, /You owe \$1\.50 change/);
  assert.deepEqual(forgiveChange(deps, 1), [{ currency: "USDT", amount: 1.5 }]);
  assert.deepEqual(owedByCurrency(deps.db, 1), []);
  const b = await ask(deps, 1, "5000 lunch");
  await retire(deps, 1, new Uint8Array([2]), 4000, "", b.request!.id);
  assert.deepEqual(owedByCurrency(deps.db, 1), [{ currency: "cNGN", amount: 1000 }]);
  assert.equal(changeOwed(deps.db, 1, "cNGN"), 1000);
});

// ---------------------------------------------------------------- returning an advance (#2)

test("v2: sending the whole advance back closes it as returned, clears it, and swaps it back to USD₮", async () => {
  const { deps } = team();
  const staffW = "0x00000000000000000000000000000000000000a1", teamW = "0x00000000000000000000000000000000000000b1";
  let swept = 0;
  deps.sweep = async () => void swept++;
  const a = await ask(deps, 1, "5000 subscription");
  deps.readTransfers = async () => ({ ok: true, time: Math.floor(Date.now() / 1000) + 5, transfers: [{ from: staffW, to: teamW, amount: 5000, logIndex: 7 }] });
  const out = await retireWithTx(deps, 1, ("0x" + "56".repeat(32)) as any);
  assert.equal(out.ok, true);
  assert.match(out.message, /Returned in full/);
  assert.equal(out.request?.status, "retired");
  assert.equal(out.request?.receipt_amount, 0);
  assert.equal(JSON.parse(out.request!.receipt_reading!).kind, "returned");
  assert.deepEqual(owedByCurrency(deps.db, 1), []); // the return settles the change of exactly the full advance
  assert.equal(swept, 1);
  // retire(id, 0, proof) on the team contract
  assert.equal(a.request!.id, out.request!.id);
  // the public log says what happened
  const log = deps.db.prepare("SELECT detail FROM txlog WHERE kind = 'retire'").get() as { detail: string };
  assert.match(log.detail, /returned in full/);
  // the same return can't close another advance
  await ask(deps, 1, "5000 subscription again");
  assert.equal((await retireWithTx(deps, 1, ("0x" + "56".repeat(32)) as any)).ok, false);
});

test("v2: a USD₮ advance returned in full isn't swapped (it's already dollars)", async () => {
  const { deps } = team();
  let swept = 0;
  deps.sweep = async () => void swept++;
  await ask(deps, 1, "20 tickets", undefined, "USDT");
  deps.readTransfers = async () => ({ ok: true, time: Math.floor(Date.now() / 1000) + 5, transfers: [{ from: "0x00000000000000000000000000000000000000a1", to: "0x00000000000000000000000000000000000000b1", amount: 20, logIndex: 1 }] });
  const out = await retireWithTx(deps, 1, ("0x" + "57".repeat(32)) as any);
  assert.equal(out.ok, true);
  assert.equal(swept, 0);
});

test("v2: paying a vendor and sending the rest back in one transaction retires with no change owed", async () => {
  const { deps } = team();
  deps.sweep = async () => {};
  await ask(deps, 1, "5000 supplies");
  const staffW = "0x00000000000000000000000000000000000000a1";
  deps.readTransfers = async () => ({ ok: true, time: Math.floor(Date.now() / 1000) + 5, transfers: [
    { from: staffW, to: "0x00000000000000000000000000000000000000ee", amount: 3500, logIndex: 1 },
    { from: staffW, to: "0x00000000000000000000000000000000000000b1", amount: 1500, logIndex: 2 },
  ] });
  const out = await retireWithTx(deps, 1, ("0x" + "58".repeat(32)) as any);
  assert.equal(out.ok, true);
  assert.equal(out.request?.receipt_amount, 3500);
  assert.match(out.message, /3,500 spent and ₦1,500 sent back/);
  assert.deepEqual(owedByCurrency(deps.db, 1), []);
});

// ---------------------------------------------------------------- owner settles receipts (4 Dec test)

import { owedToMember } from "../src/onchain.js";

async function underReview() {
  const t = team();
  t.deps.readReceipt = fakeReader("VPSDIME Invoice #702774 PAID 04/12/2026 total 5.00 USD", 702774);
  const a = await ask(t.deps, 1, "5.40 vps", undefined, "USDT");
  const out = await submitReceipt(t.deps, 1, new Uint8Array([9]), "vps.jpg", 5);
  return { ...t, a, out };
}

test("owner review: an under-spent receipt closes with the change owed (default) or forgiven", async () => {
  const { deps, out } = await underReview();
  assert.equal(out.ok, true);
  assert.equal(out.request?.status, "review");
  assert.equal(out.request?.receipt_amount, 5);
  assert.match(out.message, /Got your receipt for \$5\. I've sent it to the owner/);
  const owe = await decideReceipt(deps, out.request!.id, true);
  assert.equal(owe.request?.status, "retired");
  assert.equal(owe.request?.receipt_amount, 5);
  assert.equal(owe.request?.settle, "owed");
  assert.match(owe.message, /\$0\.40 change is owed back/);
  assert.deepEqual(owedByCurrency(deps.db, 1), [{ currency: "USDT", amount: 0.4 }]);
  const log = deps.db.prepare("SELECT detail FROM txlog WHERE kind = 'retire'").get() as any;
  assert.match(log.detail, /\$5 of \$5\.40, accepted by the owner: \$0\.40 owed back by the member/);

  const f = await underReview();
  const forgive = await decideReceipt(f.deps, f.out.request!.id, true, { remainder: "forgive" });
  assert.equal(forgive.request?.settle, "forgiven");
  assert.equal(forgive.request?.settle_amount, 0.4);
  assert.deepEqual(owedByCurrency(f.deps.db, 1), []);
  assert.match(forgive.message, /forgiven; nothing is owed/);
  assert.equal((await ask(f.deps, 1, "3 domain", undefined, "USDT")).request?.status, "paid"); // not blocked
  const dec = f.deps.db.prepare("SELECT decision, settle, settle_amount FROM receipt_decisions").get() as any;
  assert.deepEqual({ ...dec }, { decision: "accepted", settle: "forgiven", settle_amount: 0.4 });
});

test("owner review: the owner can correct the amount; rejecting keeps the advance open and is recorded", async () => {
  const { deps, out } = await underReview();
  const rej = await decideReceipt(deps, out.request!.id, false);
  assert.equal(rej.request?.status, "paid");
  assert.equal(rej.request?.rejections, 1);
  assert.equal((deps.db.prepare("SELECT decision FROM receipt_decisions").get() as any).decision, "rejected");
  // a new receipt, and the owner accepts it at the full advance
  deps.readReceipt = fakeReader("blurry", null);
  const again = await submitReceipt(deps, 1, new Uint8Array([10]), "vps2.jpg", null);
  assert.equal(again.request?.status, "review");
  const ok = await decideReceipt(deps, again.request!.id, true, { spent: 5.4 });
  assert.equal(ok.request?.status, "retired");
  assert.equal(ok.request?.settle ?? null, null);
  assert.deepEqual(owedByCurrency(deps.db, 1), []);
});

test("owner review: an over-spent receipt closes the advance in full and the team owes the member; pay back closes in one batch", async () => {
  const { deps, batches } = team();
  deps.readReceipt = fakeReader("Shop 04/12/2026 total 5.40", 5.4);
  const a = await ask(deps, 1, "5 vps", undefined, "USDT");
  const out = await submitReceipt(deps, 1, new Uint8Array([11]), "r.jpg", null);
  assert.equal(out.request?.status, "review");
  assert.match(out.request!.review_reason!, /more than the \$5 advance/);
  const ok = await decideReceipt(deps, a.request!.id, true);
  assert.equal(ok.request?.status, "retired");
  assert.equal(ok.request?.receipt_amount, 5); // on chain: the whole advance spent
  assert.equal(ok.request?.receipt_claimed, 5.4);
  assert.equal(ok.request?.settle, "owed_to_member");
  assert.match(ok.message, /group owes \$0\.40 back/);
  assert.deepEqual(owedToMember(deps.db, 1).map((o) => [o.currency, o.amount]), [["USDT", 0.4]]);
  const before = batches.length;
  const paid = await payBack(deps, a.request!.id);
  assert.equal(paid.ok, true, paid.message);
  assert.match(paid.message, /Paid .* back \$0\.40/);
  const batch = batches[before];
  const fns = batch.map((c: any) => decodeFunctionData({ abi: teamAbi, data: c.data }).functionName);
  assert.deepEqual(fns, ["advance", "retire"]); // paid and closed in the same transaction
  assert.equal(paid.request?.status, "retired");
  assert.equal(paid.request?.pays_back, a.request!.id);
  assert.deepEqual(owedToMember(deps.db, 1), []);
  assert.equal((await payBack(deps, a.request!.id)).ok, false); // only once
});

test("the owner chooses the proof: photo only refuses a vendor hash (returns still work); hash only refuses a photo", async () => {
  const { deps } = world();
  const staffW = "0x00000000000000000000000000000000000000a1", vendor = "0x00000000000000000000000000000000000000ee";
  const group = (deps.db.prepare("SELECT wallet FROM businesses WHERE id = 1").get() as { wallet: string }).wallet;
  await ask(deps, 1, "2000 diesel");
  deps.db.prepare("UPDATE businesses SET proof = 'photo' WHERE id = 1").run();
  deps.readTransfers = async () => ({ ok: true, time: Math.floor(Date.now() / 1000) + 5, transfers: [{ from: staffW, to: vendor, amount: 1800 }] });
  const byHash = await retireWithTx(deps, 1, ("0x" + "34".repeat(32)) as any);
  assert.equal(byHash.ok, false);
  assert.match(byHash.message, /photo of the receipt/);
  // Sending the whole advance back still closes it, whatever the setting.
  deps.readTransfers = async () => ({ ok: true, time: Math.floor(Date.now() / 1000) + 5, transfers: [{ from: staffW, to: group, amount: 2000 }] });
  const back = await retireWithTx(deps, 1, ("0x" + "35".repeat(32)) as any);
  assert.equal(back.request?.status, "retired");
  // Hash only: a photo is refused before anything is read or stored.
  await ask(deps, 1, "2000 diesel again");
  deps.db.prepare("UPDATE businesses SET proof = 'hash' WHERE id = 1").run();
  const photo = await submitReceipt(deps, 1, new Uint8Array([1, 2, 3]), "x.jpg", 2000);
  assert.equal(photo.ok, false);
  assert.match(photo.message, /transaction hash/);
});
