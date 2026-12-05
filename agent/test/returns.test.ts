import { test } from "node:test";
import assert from "node:assert/strict";
import type { Address, Hex } from "viem";
import { openDb, now } from "../src/db.js";
import { sweep, keyCanSell, type SweepDeps } from "../src/sweep.js";
import { teamPermissions } from "../src/permissions.js";
import { detectCurrency } from "../src/currencies.js";
import { parseRequest } from "../src/rules.js";
import { CURRENCIES } from "../src/currencies.js";
import { TEXTILE_REACTOR, TOKENS } from "../src/chain.js";
import { makeApi } from "../src/api.js";
import type { Deps } from "../src/engine.js";

const TEAM = "0x00000000000000000000000000000000000000c1" as Address;
const WALLET = "0x00000000000000000000000000000000000000b1";

test("currency named in a request: signs, codes and words; longer signs before $", () => {
  const cases: [string, string | null][] = [
    ["$20 claude", "USDT"], ["20 usdt hosting", "USDT"], ["20 USD₮ hosting", "USDT"], ["US$20 x", "USDT"], ["20 dollars x", "USDT"],
    ["₦5000 data", "cNGN"], ["5000 naira data", "cNGN"], ["5000 ngn data", "cNGN"],
    ["R$50 lunch", "wBRL"], ["50 reais lunch", "wBRL"], ["MX$200 taxi", "wMXN"], ["AR$5000 bus", "wARS"], ["COL$20000 snacks", "wCOP"],
    ["Rp 50000 coffee", "IDRX"], ["50000 rupiah coffee", "IDRX"],
    ["20 claude", null], ["100 pesos taxi", null], ["5000 lunch for the real team", "wBRL"],
  ];
  for (const [t, want] of cases) assert.equal(detectCurrency(t), want, t);
  // the sign never ends up in the purpose
  assert.equal(parseRequest("20 USD₮ hosting")?.purpose, "hosting");
  assert.equal(parseRequest("$20 claude subscription")?.amount, 20);
});

test("new agent keys may approve each payout currency, capped at the USD₮ cap at today's rate", () => {
  const p = teamPermissions(TEAM, 100, { cNGN: 1450.7, wBRL: 5.43, IDRX: null });
  const approve = p.calls.filter((c: any) => c.signature === "approve(address,uint256)").map((c: any) => c.to);
  assert.deepEqual(approve, [TOKENS.USDT, CURRENCIES.cNGN.address, CURRENCIES.wBRL.address]);
  assert.ok(!p.calls.some((c: any) => /transfer/.test(c.signature ?? "")));
  const cap = (t: string) => p.spend.find((s) => s.token === t)!.limit;
  assert.equal(cap(TOKENS.USDT), 100_000_000n);
  assert.equal(cap(CURRENCIES.cNGN.address), 145_070n * 1_000_000n); // ₦145,070 at 6 decimals
  assert.equal(cap(CURRENCIES.wBRL.address), 543n * 10n ** 18n);
  assert.equal(p.spend.find((s) => s.token === CURRENCIES.IDRX.address), undefined); // no rate, no permission
  // the key we can read back says what it can sell
  const json = JSON.stringify({ permissions: { calls: p.calls, spend: p.spend.map((s) => ({ ...s, limit: s.limit.toString() })) } });
  assert.equal(keyCanSell(json, CURRENCIES.cNGN.address), true);
  assert.equal(keyCanSell(json, CURRENCIES.IDRX.address), false);
  // keys granted before returns existed can't
  const old = JSON.stringify({ permissions: { calls: [{ to: TOKENS.USDT, signature: "approve(address,uint256)" }, { to: TEXTILE_REACTOR }], spend: [{ token: TOKENS.USDT, limit: "1", period: "day" }] } });
  assert.equal(keyCanSell(old, CURRENCIES.cNGN.address), false);
  assert.equal(keyCanSell(null, CURRENCIES.cNGN.address), false);
});

function sweepWorld(opts: { canSell: boolean; balances: Record<string, bigint>; minimum?: boolean }) {
  const db = openDb("/tmp", ":memory:");
  const session = opts.canSell
    ? JSON.stringify({ permissions: { calls: Object.values(CURRENCIES).map((c) => ({ to: c.address, signature: "approve(address,uint256)" })), spend: Object.values(CURRENCIES).map((c) => ({ token: c.address, limit: "1", period: "day" })) } })
    : JSON.stringify({ permissions: { calls: [{ to: TOKENS.USDT, signature: "approve(address,uint256)" }], spend: [{ token: TOKENS.USDT, limit: "1", period: "day" }] } });
  db.prepare("INSERT INTO businesses (name, wallet, policy, session_json, approval_over, owner_token, created_at, version) VALUES ('Quab', ?, ?, ?, 50, 'T', ?, 2)").run(WALLET, TEAM, session, now());
  const b = db.prepare("SELECT * FROM businesses").get() as any;
  const told: string[] = [];
  const runs: { to: string; data: Hex }[][] = [];
  const balances = { ...opts.balances };
  const d: SweepDeps = {
    db,
    balanceOf: async (token) => balances[token] ?? 0n,
    quoteSell: async (_t, token, sell) => {
      if (opts.minimum) throw new Error('Textile 400: {"message":"sellAmount is below the RFQ minimum"}');
      return { rfqId: "q", claimToken: "c", takerPays: sell, buyAmount: 3_450_000n, rateRay: 0n, expiresAt: Date.now() + 60000, reactor: TEXTILE_REACTOR, swap: { to: TEXTILE_REACTOR, data: "0xbeef", value: 0n } };
    },
    run: async (_b, calls) => (runs.push(calls), ("0x" + "ab".repeat(32)) as Hex),
    reportSwap: async () => {},
    tellOwner: async (_b, text) => void told.push(text),
    publicUrl: "https://imprest.example",
  };
  return { d, b, told, runs, balances };
}

test("sweep: the agent sells returned money for USD₮ when its key allows it", async () => {
  const w = sweepWorld({ canSell: true, balances: { [CURRENCIES.cNGN.address]: 5_000_000_000n } });
  const out = await sweep(w.d, w.b);
  assert.deepEqual(out.map((o) => [o.currency, o.amount, o.outcome]), [["cNGN", 5000, "swapped"]]);
  assert.equal(w.runs.length, 1);
  assert.equal(w.runs[0].length, 3); // approve cNGN to Textile, swap, approve 0
  assert.equal(w.runs[0][0].to, CURRENCIES.cNGN.address);
  assert.equal(w.runs[0][1].to, TEXTILE_REACTOR);
  assert.match(w.told[0], /Swapped ₦5,000 .* back to \$3\.45/);
});

test("sweep: with an older key the owner is told once (again only when the balance changes)", async () => {
  const w = sweepWorld({ canSell: false, balances: { [CURRENCIES.wBRL.address]: 50n * 10n ** 18n } });
  assert.equal((await sweep(w.d, w.b))[0].outcome, "owner");
  await sweep(w.d, w.b);
  assert.equal(w.runs.length, 0);
  assert.equal(w.told.length, 1);
  assert.match(w.told[0], /R\$50 returned .* one passkey tap: https:\/\/imprest\.example\/owner\.html/);
  w.balances[CURRENCIES.wBRL.address] = 80n * 10n ** 18n;
  await sweep(w.d, w.b);
  assert.equal(w.told.length, 2);
});

test("sweep: under Textile's minimum it waits; USD₮ and empty balances are left alone", async () => {
  const w = sweepWorld({ canSell: true, minimum: true, balances: { [CURRENCIES.cNGN.address]: 500_000_000n, [TOKENS.USDT]: 9_000_000n } });
  const out = await sweep(w.d, w.b);
  assert.deepEqual(out.map((o) => o.outcome), ["below_minimum"]);
  assert.equal(w.runs.length, 0);
  assert.equal(w.told.length, 0);
});

test("owner: rename the team; the swap-back quote needs a payout currency with a balance", async () => {
  const db = openDb("/tmp", ":memory:");
  const engine = { db } as unknown as Deps;
  const balances: Record<string, bigint> = { [CURRENCIES.cNGN.address]: 2_000_000_000n };
  const a = makeApi({
    engine, botUsername: "B", dataDir: "/tmp", sessionKey: () => ({ address: "0x00000000000000000000000000000000000000d1", publicKey: "0x01" }), policyOf: async () => TEAM,
    teamOf: async () => TEAM,
    balanceOf: async (t) => balances[t] ?? 0n,
    quoteSell: async (_t, _k, sell) => ({ rfqId: "q1", claimToken: "c", takerPays: sell, buyAmount: 1_380_000n, rateRay: 0n, expiresAt: Date.now() + 60000, reactor: TEXTILE_REACTOR, swap: { to: TEXTILE_REACTOR, data: "0xbeef", value: 0n } }),
  });
  const post = (path: string, body: unknown, token?: string, method = "POST") =>
    a.request(path, { method, headers: { "content-type": "application/json", ...(token ? { "x-owner-token": token } : {}) }, body: JSON.stringify(body) });
  const biz = (await (await post("/api/businesses", { name: "Quab", wallet: WALLET })).json()) as any;
  assert.equal((await post("/api/me", { name: "   " }, biz.ownerToken, "PATCH")).status, 400);
  assert.equal((await post("/api/me", { name: "  Quab   Collective " }, biz.ownerToken, "PATCH")).status, 200);
  const me = (await (await a.request("/api/me", { headers: { "x-owner-token": biz.ownerToken } })).json()) as any;
  assert.equal(me.business.name, "Quab Collective");
  assert.deepEqual(me.business.agentSwapsBack, []);
  assert.equal((await post("/api/me", { name: "x" }, undefined, "PATCH")).status, 401); // no token, no rename
  assert.equal((await post("/api/me/swap-back", { currency: "USDT" }, biz.ownerToken)).status, 400);
  assert.equal((await post("/api/me/swap-back", { currency: "wBRL" }, biz.ownerToken)).status, 409); // nothing held
  const q = (await (await post("/api/me/swap-back", { currency: "cNGN" }, biz.ownerToken)).json()) as any;
  assert.equal(q.sell, 2000);
  assert.equal(q.usd, 1.38);
  assert.equal(q.calls.length, 3);
  assert.equal(q.calls[0].to, CURRENCIES.cNGN.address);
  assert.equal((await post("/api/me/swap-back/done", { rfqId: "nope", tx: "0x" + "1".repeat(64) }, biz.ownerToken)).status, 404);
  assert.equal((await post("/api/me/swap-back/done", { rfqId: "q1", tx: "0x" + "1".repeat(64) }, biz.ownerToken)).status, 200);
});

test("member page: payout currencies to pick from (theirs first), and change owed per currency", async () => {
  const db = openDb("/tmp", ":memory:");
  const engine = { db, readLimits: async () => null } as unknown as Deps;
  const a = makeApi({ engine, botUsername: "B", dataDir: "/tmp", sessionKey: () => ({ address: "0x00000000000000000000000000000000000000d1", publicKey: "0x01" }), policyOf: async () => TEAM, teamOf: async () => TEAM });
  db.prepare("INSERT INTO businesses (name, wallet, approval_over, owner_token, created_at, version) VALUES ('Quab', ?, 50, 'T', ?, 2)").run(WALLET, now());
  db.prepare("INSERT INTO staff (business_id, name, wallet, per_request, daily, invite_token, currency) VALUES (1, 'Ada', '0x00000000000000000000000000000000000000a1', 20, 50, 'inv', 'cNGN')").run();
  db.prepare("INSERT INTO requests (business_id, staff_id, amount, purpose, category, status, onchain_id, memo, created_at, currency, receipt_amount) VALUES (1, 1, 20, 'hosting', 'utilities', 'retired', 'x1', '', ?, 'USDT', 18)").run(now());
  const me = (await (await a.request("/api/staff/inv")).json()) as any;
  assert.equal(me.currencies[0].code, "cNGN");
  assert.equal(me.currencies.length, Object.keys(CURRENCIES).length);
  assert.deepEqual(me.owed, [{ currency: "USDT", amount: 2, token: { address: TOKENS.USDT, decimals: 6 } }]);
});

test("swap-backs go on the public log as Textile conversions, including ones recorded before", async () => {
  const { logSwapBack, backfillSwapBacks } = await import("../src/onchain.js");
  const db = openDb("/tmp", ":memory:");
  db.prepare("INSERT INTO businesses (name, wallet, owner_token, created_at) VALUES ('Mini kitchen', '0x951121D4eb582B9a964eBEc9c16BC29E48892DBb', 'o', 1)").run();
  const h = (c: string) => `0x${c.repeat(64)}`;
  logSwapBack(db, 1, h("a"), "cNGN", 5000, 3.41);
  assert.equal(backfillSwapBacks(db), 0); // a fresh server: no sweeps table yet, nothing to copy, no crash
  db.prepare("INSERT INTO sweeps (business_id, currency, amount, outcome, tx, usd, created_at) VALUES (1, 'wBRL', 5.7, 'swapped', ?, 1.01, 7)").run(h("b"));
  db.prepare("INSERT INTO sweeps (business_id, currency, amount, outcome, tx, usd, created_at) VALUES (1, 'cNGN', 5000, 'swapped', ?, 3.41, 8)").run(h("a"));
  assert.equal(backfillSwapBacks(db), 1); // the one not already logged
  assert.equal(backfillSwapBacks(db), 0); // once
  const rows = db.prepare("SELECT hash, kind, detail FROM txlog ORDER BY detail").all() as any[];
  assert.deepEqual(rows.map((r) => [r.kind, r.detail]), [
    ["swapback", "5,000 cNGN -> 3.41 USDT"],
    ["swapback", "5.7 wBRL -> 1.01 USDT"],
  ]);
});
