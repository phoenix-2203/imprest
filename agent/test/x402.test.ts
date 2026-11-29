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
