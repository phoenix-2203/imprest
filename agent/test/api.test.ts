import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.js";
import { makeApi } from "../src/api.js";
import type { Deps } from "../src/engine.js";

const WALLET = "0x00000000000000000000000000000000000000B1";
const POLICY = "0x00000000000000000000000000000000000000C1";
const KEY = { address: "0x00000000000000000000000000000000000000d1" as const, publicKey: "0xabcdef" };

function app() {
  const db = openDb("/tmp", ":memory:");
  const engine = { db } as unknown as Deps;
  return makeApi({ engine, botUsername: "ImprestBot", dataDir: "/tmp", sessionKey: () => KEY, policyOf: async () => POLICY });
}

const json = (body: unknown, token?: string) => ({
  method: "POST",
  headers: { "content-type": "application/json", ...(token ? { "x-owner-token": token } : {}) },
  body: JSON.stringify(body),
});

test("owner onboarding: create, hand over the session, add staff", async () => {
  const a = app();
  const res = await a.request("/api/businesses", json({ name: "Ade Stores", wallet: WALLET }));
  assert.equal(res.status, 200);
  const biz = (await res.json()) as any;
  assert.match(biz.ownerLink, /t\.me\/ImprestBot\?start=o_/);
  assert.equal(biz.sessionKey.publicKey, KEY.publicKey);

  const wrongKey = await a.request("/api/me/session", json({ session: { walletAddress: WALLET, publicKey: "0x99" } }, biz.ownerToken));
  assert.equal(wrongKey.status, 400);
  const ok = await a.request("/api/me/session", json({ session: { walletAddress: WALLET, publicKey: KEY.publicKey } }, biz.ownerToken));
  assert.equal(((await ok.json()) as any).policy, POLICY);

  const st = await a.request("/api/me/staff", json({ name: "Tunde", wallet: "0x00000000000000000000000000000000000000a1", perRequest: 20000, daily: 30000 }, biz.ownerToken));
  const staff = (await st.json()) as any;
  assert.match(staff.inviteLink, /start=s_/);

  const me = (await (await a.request("/api/me", { headers: { "x-owner-token": biz.ownerToken } })).json()) as any;
  assert.equal(me.business.live, true);
  assert.equal(me.staff.length, 1);
  assert.equal(me.staff[0].invite_token, undefined);
});

test("owner endpoints refuse without the token, proof is public", async () => {
  const a = app();
  assert.equal((await a.request("/api/me")).status, 401);
  const proof = (await (await a.request("/api/proof")).json()) as any;
  assert.deepEqual(proof.transactions, []);
});

test("bad input is refused", async () => {
  const a = app();
  assert.equal((await a.request("/api/businesses", json({ name: "", wallet: "nope" }))).status, 400);
  assert.equal((await a.request("/report/x/2026-12")).status, 404);
});

test("owner decides from the web, only for their own store; revokes land on the ledger", async () => {
  const db = openDb("/tmp", ":memory:");
  const calls: [number, boolean][] = [];
  const hooks = {
    decide: async (id: number, yes: boolean) => (calls.push([id, yes]), { ok: true, message: yes ? "Paid." : "Declined." }),
    receipt: async () => ({ ok: true, message: "Retired." }),
  };
  const a = makeApi({ engine: { db } as unknown as Deps, botUsername: "B", dataDir: "/tmp", sessionKey: () => KEY, policyOf: async () => POLICY, hooks });
  const biz = (await (await a.request("/api/businesses", json({ name: "Ade", wallet: WALLET }))).json()) as any;
  const other = (await (await a.request("/api/businesses", json({ name: "Other", wallet: "0x00000000000000000000000000000000000000b2" }))).json()) as any;
  db.prepare("INSERT INTO staff (business_id, name, wallet, per_request, daily, invite_token) VALUES (1, 'T', '0x00000000000000000000000000000000000000a1', 1, 1, 'i')").run();
  db.prepare("INSERT INTO requests (business_id, staff_id, amount, purpose, category, status, onchain_id, memo, created_at) VALUES (1, 1, 15000, 'repair', 'repairs', 'pending_approval', '', '', 1)").run();
  const no = await a.request("/api/me/requests/1/decision", json({ yes: true }, other.ownerToken));
  assert.equal(no.status, 404);
  const yes = (await (await a.request("/api/me/requests/1/decision", json({ yes: true }, biz.ownerToken))).json()) as any;
  assert.equal(yes.message, "Paid.");
  assert.deepEqual(calls, [[1, true]]);
  await a.request("/api/me/revoked", json({ hash: `0x${"ab".repeat(32)}` }, biz.ownerToken));
  const proof = (await (await a.request("/api/proof")).json()) as any;
  assert.equal(proof.transactions[0].kind, "revoke");
});

test("a v1 store not yet switched on can move to v2 team rules; a live one can't", async () => {
  const a = app();
  const biz = (await (await a.request("/api/businesses", json({ name: "Old Store", wallet: WALLET }))).json()) as any;
  const patch = (body: unknown) => a.request("/api/me", { ...json(body, biz.ownerToken), method: "PATCH" });
  assert.equal((await patch({ upgrade: true })).status, 200);
  const me = (await (await a.request("/api/me", { headers: { "x-owner-token": biz.ownerToken } })).json()) as any;
  assert.equal(me.business.version, 2);
  assert.equal(me.business.approvalOver, 50);

  const b2 = (await (await a.request("/api/businesses", json({ name: "Live Store", wallet: "0x00000000000000000000000000000000000000b2" }))).json()) as any;
  await a.request("/api/me/session", json({ session: { walletAddress: "0x00000000000000000000000000000000000000b2", publicKey: KEY.publicKey } }, b2.ownerToken));
  const live = await a.request("/api/me", { ...json({ upgrade: true }, b2.ownerToken), method: "PATCH" });
  assert.equal(live.status, 409);
});

test("a fresh agent key only while the agent is off", async () => {
  const db = openDb("/tmp", ":memory:");
  const fresh = { address: "0x00000000000000000000000000000000000000d2" as const, publicKey: "0x1234" };
  const a = makeApi({ engine: { db } as unknown as Deps, botUsername: "ImprestBot", dataDir: "/tmp", sessionKey: () => KEY, rotateKey: () => fresh, policyOf: async () => POLICY });
  const biz = (await (await a.request("/api/businesses", json({ name: "Re Store", wallet: WALLET }))).json()) as any;
  const r = (await (await a.request("/api/me/new-key", json({}, biz.ownerToken))).json()) as any;
  assert.equal(r.sessionKey.publicKey, "0x1234");
  await a.request("/api/me/session", json({ session: { walletAddress: WALLET, publicKey: KEY.publicKey } }, biz.ownerToken));
  assert.equal((await a.request("/api/me/new-key", json({}, biz.ownerToken))).status, 409);
});

test("members see an indicative rate for their currency", async () => {
  const db = openDb("/tmp", ":memory:");
  const engine = { db, quoteFor: async () => ({ takerPays: 18_400_000n }) } as unknown as Deps;
  const a = makeApi({ engine, botUsername: "ImprestBot", dataDir: "/tmp", sessionKey: () => KEY, policyOf: async () => POLICY, teamOf: async () => POLICY });
  const biz = (await (await a.request("/api/businesses", json({ name: "Team", wallet: WALLET }))).json()) as any;
  await a.request("/api/me/session", json({ session: { walletAddress: WALLET, publicKey: KEY.publicKey } }, biz.ownerToken));
  const st = (await (await a.request("/api/me/staff", json({ name: "Ana", wallet: "0x00000000000000000000000000000000000000a1", perRequest: 20, daily: 50, currency: "wBRL" }, biz.ownerToken))).json()) as any;
  const invite = st.webLink.split("#")[1];
  const r = (await (await a.request(`/api/staff/${invite}/rate`)).json()) as any;
  assert.equal(r.currency, "wBRL");
  assert.ok(Math.abs(r.perUsd - 100 / 18.4) < 1e-9);
});

test("retire by transaction hash refuses junk before touching the chain", async () => {
  const a = app();
  const biz = (await (await a.request("/api/businesses", json({ name: "Hash Team", wallet: WALLET }))).json()) as any;
  const st = (await (await a.request("/api/me/staff", json({ name: "Ana", wallet: "0x00000000000000000000000000000000000000a1", perRequest: 20, daily: 50 }, biz.ownerToken))).json()) as any;
  const invite = st.webLink.split("#")[1];
  const bad = await a.request(`/api/staff/${invite}/retire-tx`, json({ hash: "0x123" }));
  assert.equal(bad.status, 400);
});

test("a member's wallet is accepted in any letter case", async () => {
  const a = app();
  const biz = (await (await a.request("/api/businesses", json({ name: "Case Team", wallet: WALLET }))).json()) as any;
  const mixed = "0x82B812c09dEDe4ae2000000000000000000000Aa"; // bad checksum casing
  const ok = await a.request("/api/me/staff", json({ name: "James", wallet: mixed, perRequest: 25, daily: 50 }, biz.ownerToken));
  assert.equal(ok.status, 200);
  const bad = await a.request("/api/me/staff", json({ name: "James", wallet: "0x82b8", perRequest: 25, daily: 50 }, biz.ownerToken));
  assert.match(((await bad.json()) as any).error, /isn't valid/);
});

test("receipts and the full record: owner sees the team, a member only their own", async () => {
  const a = app();
  const biz = (await (await a.request("/api/businesses", json({ name: "Rec Team", wallet: WALLET }))).json()) as any;
  const add = async (name: string, wallet: string) =>
    ((await (await a.request("/api/me/staff", json({ name, wallet, perRequest: 20, daily: 50, currency: "wBRL" }, biz.ownerToken))).json()) as any).webLink.split("#")[1];
  const ana = await add("Ana", "0x00000000000000000000000000000000000000a1");
  const bo = await add("Bo", "0x00000000000000000000000000000000000000a2");
  const rows = await a.request(`/records/${biz.ownerToken}.csv`);
  assert.equal(rows.status, 200);
  assert.match(rows.headers.get("content-disposition") ?? "", /imprest-group-payouts/);
  assert.match(await rows.text(), /^id,requested_utc,paid_utc,member/);
  assert.equal((await a.request(`/records/${ana}.csv`)).status, 200);
  assert.equal((await a.request(`/records/nope.csv`)).status, 404);
  assert.equal((await a.request(`/slip/${bo}/999`)).status, 404);
});

test("proof tags follow TEAM_WALLETS as it is now: a wallet added later re-tags its old rows as test", async () => {
  const db = openDb("/tmp", ":memory:");
  const W = "0x2aD342e0E8BcEAA2e4E31A29250b0b5800de52a0";
  db.prepare("INSERT INTO businesses (name, wallet, owner_token, created_at) VALUES ('Ph0enix Stores', ?, 'o', 1)").run(W);
  db.prepare("INSERT INTO businesses (name, wallet, owner_token, created_at) VALUES ('Quabnix', '0xec509acEb3A67083F701fa330cD5b0F4cBDb089e', 'q', 1)").run();
  const ins = db.prepare("INSERT INTO txlog (hash, business_id, kind, detail, counterparty, team, created_at) VALUES (?, ?, 'disburse', 'x', ?, 0, 5)");
  ins.run(`0x${"1".repeat(64)}`, 1, "0x00000000000000000000000000000000000000a1"); // logged before the wallet was listed
  ins.run(`0x${"2".repeat(64)}`, 2, "0x00000000000000000000000000000000000000a2");
  const engine = { db, isTeam: (w: string) => w.toLowerCase() === W.toLowerCase() } as unknown as Deps;
  const a = makeApi({ engine, botUsername: "B", dataDir: "/tmp", sessionKey: () => KEY, policyOf: async () => POLICY });
  const p = (await (await a.request("/api/proof")).json()) as any;
  const byGroup = Object.fromEntries(p.transactions.map((t: any) => [t.business, t.team]));
  assert.equal(byGroup["Ph0enix Stores"], 1);
  assert.equal(byGroup["Quabnix"], 0);
  assert.equal(p.staffPaid, 1); // only Quabnix's member counts as a real person paid
  assert.equal(p.transactions[0].wallet, undefined);
});
