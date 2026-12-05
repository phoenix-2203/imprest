import { test } from "node:test";
import assert from "node:assert/strict";
import { fiddle } from "../src/demo.js";

test("the fiddle demo refuses for the real reasons and never leaks a transaction", async () => {
  const over = await fiddle("over");
  assert.match(over[0].reply, /over your limit of \$50/);
  const open = await fiddle("open");
  assert.equal(open[0].status, "paid");
  assert.match(open[1].reply, /advance to retire/);
  const dup = await fiddle("dup");
  assert.equal(dup[1].status, "retired");
  assert.match(dup[3].reply, /already been used/);
  const stranger = await fiddle("stranger");
  assert.match(stranger[0].reply, /not on this group's list/);
  const fair = await fiddle("fair");
  assert.equal(fair[1].status, "retired");
  assert.match(fair[1].reply, /Retired\. Thank you/);
  assert.doesNotMatch(JSON.stringify([over, open, dup, stranger, fair]), /0x0{20}/);
});
