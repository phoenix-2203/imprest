import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb, now } from "../src/db.js";
import { ask, type Deps } from "../src/engine.js";
import { TEXTILE_REACTOR } from "../src/chain.js";

test("each payout is confirmed after the reply and marked verified", async () => {
  const db = openDb("/tmp", ":memory:");
  db.prepare("INSERT INTO businesses (name, wallet, policy, session_json, approval_over, owner_token, created_at) VALUES ('A', '0x00000000000000000000000000000000000000b1', '0x00000000000000000000000000000000000000c1', '{}', 10000, 't', ?)").run(now());
  db.prepare("INSERT INTO staff (business_id, name, tg_id, wallet, per_request, daily, invite_token) VALUES (1, 'T', '1', '0x00000000000000000000000000000000000000a1', 20000, 30000, 'i')").run();
  const N = (n: number) => BigInt(n) * 1_000_000n;
  const checked: string[] = [];
  const deps: Deps = {
    db, bufferNaira: 0,
    readLimits: async () => ({ active: true, openAdvances: 0, maxOpen: 1, perRequestUnits: N(20000), dailyLeft: N(30000), floatLeft: N(100000) }),
    cngnBalance: async () => N(100000),
    quote: async () => { throw new Error("no"); }, reportSwap: async () => {},
    run: async () => `0x${"ab".repeat(32)}`,
    confirmTx: async (h) => { checked.push(h); return true; },
  };
  void TEXTILE_REACTOR;
  await ask(deps, 1, "2000 transport");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(checked.length, 1);
  const row = db.prepare("SELECT verified FROM txlog").get() as { verified: number };
  assert.equal(row.verified, 1);
});

test("x402 payments are signed in-process: an EIP-3009 authorization the gateway can verify, capped at $0.02", async () => {
  const { signExactPayment } = await import("../src/x402.js");
  const { privateKeyToAccount } = await import("viem/accounts");
  const { recoverTypedDataAddress } = await import("viem");
  const key = `0x${"42".repeat(32)}` as const;
  const offer = { scheme: "exact", network: "celo", maxAmountRequired: "10000", payTo: "0x20faAca5F980E29639A0FCC6dcA6988E18ed333B", asset: "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e", maxTimeoutSeconds: 60, extra: { name: "Tether USD", version: "1" } };
  const p = JSON.parse(Buffer.from(await signExactPayment(key, offer, 1_000_000), "base64").toString());
  assert.equal(p.x402Version, 1);
  assert.equal(p.scheme, "exact");
  const a = p.payload.authorization;
  assert.equal(a.value, "10000");
  assert.equal(a.validBefore, String(1_000_000 + 60));
  const who = await recoverTypedDataAddress({
    domain: { name: "Tether USD", version: "1", chainId: 42220, verifyingContract: offer.asset as `0x${string}` },
    types: { TransferWithAuthorization: [{ name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" }, { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" }] },
    primaryType: "TransferWithAuthorization",
    message: { ...a, value: BigInt(a.value), validAfter: BigInt(a.validAfter), validBefore: BigInt(a.validBefore) },
    signature: p.payload.signature,
  });
  assert.equal(who, privateKeyToAccount(key).address);
  await assert.rejects(signExactPayment(key, { ...offer, maxAmountRequired: "50000" }), /above/);
});

test("past transactions are checked together in one paid call", async () => {
  const { checkUnverified } = await import("../src/x402.js");
  const db = openDb("/tmp", ":memory:");
  const h = (c: string) => `0x${c.repeat(64)}`;
  const ins = db.prepare("INSERT INTO txlog (hash, business_id, kind, detail, counterparty, team, created_at) VALUES (?, 1, 'disburse', '', NULL, 0, ?)");
  ins.run(h("a"), 1000); ins.run(h("b"), 1000); ins.run(h("c"), 1000); ins.run(h("d"), 99_990);
  db.prepare("UPDATE txlog SET verified = 1 WHERE hash = ?").run(h("c"));
  let calls = 0;
  const out = await checkUnverified(db as any, async (list) => { calls++; return list.map((x) => ((x.params[0] as string) === h("a") ? { status: "0x1" } : null)); }, 100_000);
  assert.equal(calls, 1);
  assert.deepEqual(out, { checked: 2, confirmed: 1 }); // c already checked, d too new
  const v = Object.fromEntries((db.prepare("SELECT hash, verified FROM txlog").all() as any[]).map((r) => [r.hash, r.verified]));
  assert.equal(v[h("a")], 1);
  assert.equal(v[h("b")], 0); // unknown to Celo after an hour: not paid for again
  assert.equal(v[h("d")], null);
});
