import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeFunctionData, type Hex } from "viem";
import { openDb, now } from "../src/db.js";
import { ask, type Deps } from "../src/engine.js";
import { teamAbi, TEXTILE_REACTOR } from "../src/chain.js";

const USD = (n: number) => BigInt(Math.round(n * 1e6));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("giveaway rush: 20 members ask for ₦2,000 in the same instant against a $14 float", async () => {
  const db = openDb("/tmp", ":memory:");
  db.prepare("INSERT INTO businesses (name, wallet, policy, session_json, approval_over, owner_token, created_at, version) VALUES ('Community', '0x00000000000000000000000000000000000000b1', '0x00000000000000000000000000000000000000c1', '{}', 50, 'O', ?, 2)").run(now());
  for (let i = 1; i <= 20; i++)
    db.prepare("INSERT INTO staff (business_id, name, tg_id, wallet, per_request, daily, invite_token, currency) VALUES (1, ?, ?, ?, 2, 2, ?, 'cNGN')").run(`Member ${i}`, String(100 + i), `0x${i.toString(16).padStart(40, "0")}`, `inv${i}`);

  let float = USD(14); // the owner funds $14 of USD₮
  const price = USD(1.38); // ₦2,000 at about ₦1,450 per dollar
  let inFlight = 0, collisions = 0, txn = 0;
  const paidTo: string[] = [];
  const deps: Deps = {
    db,
    bufferNaira: 0,
    cngnBalance: async () => 0n,
    readLimits: async () => ({ active: true, openAdvances: 0, maxOpen: 1, perRequestUnits: USD(2), dailyLeft: USD(2), floatLeft: float }),
    quote: async () => { throw new Error("v1 only"); },
    // Textile: a fresh firm quote each time, after a little network delay
    quoteFor: async (_taker, _token, buy) => {
      await sleep(20 + Math.random() * 60);
      return { rfqId: `r${Math.random()}`, claimToken: "c", takerPays: price, buyAmount: buy, rateRay: 0n, expiresAt: Date.now() + 30_000, reactor: TEXTILE_REACTOR, swap: { to: TEXTILE_REACTOR, data: "0xabcd", value: 0n } };
    },
    reportSwap: async () => {},
    // Altana relay from ONE group wallet: two at once is a nonce clash; an empty float reverts
    run: async (_b, calls) => {
      inFlight++;
      if (inFlight > 1) collisions++;
      await sleep(30 + Math.random() * 50);
      inFlight--;
      if (float < price) throw new Error("ERC20: transfer amount exceeds balance");
      float -= price;
      const adv = decodeFunctionData({ abi: teamAbi, data: calls[calls.length - 1].data as Hex });
      paidTo.push(String((adv.args as any)[1]));
      return `0x${(++txn).toString(16).padStart(64, "0")}` as Hex;
    },
  };

  const t0 = Date.now();
  const outs = await Promise.all(Array.from({ length: 20 }, (_, i) => ask(deps, i + 1, "2000 data for the community call")));
  const secs = ((Date.now() - t0) / 1000).toFixed(1);

  const paid = outs.filter((o) => o.request?.status === "paid");
  const low = outs.filter((o) => /float is low/.test(o.message));
  console.log(`  20 asked at once → ${paid.length} paid, ${low.length} told the float is low, ${collisions} relay collisions, ${secs}s, float left $${(Number(float) / 1e6).toFixed(2)}`);
  console.log(`  first reply: "${paid[0].message.slice(0, 60)}…"   last reply: "${low.at(-1)?.message}"`);

  assert.equal(collisions, 0); // never two payouts from the wallet at once
  assert.equal(paid.length, 10); // $14 / $1.38 = 10 payouts
  assert.equal(low.length, 10); // everyone else gets a clear message, not an error
  assert.equal(new Set(paidTo).size, 10); // ten different people, nobody twice
  assert.ok(float >= 0n && float < price); // nothing overspent
  assert.equal(paid.every((o) => /Sent ₦2,000 cNGN/.test(o.message)), true);
  const failed = db.prepare("SELECT COUNT(*) n FROM requests WHERE status = 'failed'").get() as { n: number };
  assert.equal(failed.n, 10);
});
