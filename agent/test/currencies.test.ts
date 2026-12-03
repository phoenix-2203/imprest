import { test } from "node:test";
import assert from "node:assert/strict";
import { units, fromBase, money } from "../src/currencies.js";

test("converts whole units to each token's decimals exactly", () => {
  assert.equal(units("cNGN", 8000), 8_000_000_000n);
  assert.equal(units("IDRX", 150000.5), 15_000_050n);
  assert.equal(units("wBRL", 120.5), 120_500_000_000_000_000_000n);
  assert.equal(units("USDT", 0.1 + 0.2), 300_000n);
  assert.equal(fromBase("wBRL", 120_500_000_000_000_000_000n), 120.5);
  assert.equal(money("cNGN", 8000), "₦8,000");
  assert.equal(money("USDT", 40.5), "$40.50");
});
