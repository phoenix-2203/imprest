import { test } from "node:test";
import assert from "node:assert/strict";
import { inLine } from "../src/queue.js";

test("payouts for one group run one at a time, in arrival order; a failure doesn't block the line", async () => {
  let running = 0, most = 0;
  const done: number[] = [];
  const job = (i: number, ms: number, fail = false) => () =>
    new Promise<number>((res, rej) => {
      running++; most = Math.max(most, running);
      setTimeout(() => { running--; done.push(i); fail ? rej(new Error("relay said no")) : res(i); }, ms);
    });
  // 20 members press "ask" in the same instant; #3 fails; another group's payout runs alongside
  const all = Array.from({ length: 20 }, (_, i) => inLine("pay:1", job(i, 20 - i, i === 3)));
  const other = inLine("pay:2", job(99, 5));
  const results = await Promise.allSettled(all);
  await other;
  assert.equal(most, 2); // at most one per group (group 1 + group 2 side by side)
  assert.deepEqual(done.filter((i) => i !== 99), Array.from({ length: 20 }, (_, i) => i)); // first come, first paid
  assert.equal(results[3].status, "rejected");
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 19);
});
