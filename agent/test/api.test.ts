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
