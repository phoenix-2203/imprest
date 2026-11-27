import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRequest, categorize, check } from "../src/rules.js";

test("parses requests the way staff type them", () => {
  assert.deepEqual(parseRequest("8000 diesel for gen"), { amount: 8000, purpose: "diesel for gen", category: "fuel" });
  assert.deepEqual(parseRequest("₦8,500 for printer ink"), { amount: 8500, purpose: "printer ink", category: "supplies" });
  assert.deepEqual(parseRequest("transport 2.5k"), { amount: 2500, purpose: "transport", category: "transport" });
  assert.deepEqual(parseRequest("light token 5000"), { amount: 5000, purpose: "light token", category: "utilities" });
  assert.equal(parseRequest("hello"), null);
  assert.equal(parseRequest("5000"), null);
});

test("unknown purposes fall back to other", () => {
  assert.equal(categorize("birthday cake for madam"), "other");
});

const base = { perRequest: 20000, dailyLeft: 30000, floatLeft: 100000, openAdvances: 0, maxOpen: 1, active: true };

test("checks mirror the contract", () => {
  assert.deepEqual(check(8000, base, 10000), { ok: true, needsOwner: false });
  assert.deepEqual(check(15000, base, 10000), { ok: true, needsOwner: true });
  assert.equal(check(25000, base, 10000).ok, false);
  assert.equal(check(8000, { ...base, openAdvances: 1 }, 10000).ok, false);
  assert.equal(check(8000, { ...base, dailyLeft: 5000 }, 10000).ok, false);
  assert.equal(check(8000, { ...base, floatLeft: 5000 }, 10000).ok, false);
  assert.equal(check(8000, { ...base, active: false }, 10000).ok, false);
});
