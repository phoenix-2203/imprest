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

import { txHashIn } from "../src/rules.js";

test("a transaction hash is found anywhere in a message, bare or in an explorer link", () => {
  const h = "0x9d2d459c3bb44ea2d9705e75bfdc2e3fc1abe946a79a729af41c54fcddfb5d05";
  assert.equal(txHashIn(`Here is the hash\n\n${h}`), h);
  assert.equal(txHashIn(`https://celoscan.io/tx/${h}`), h);
  assert.equal(txHashIn(`https://explorer.celo.org/mainnet/tx/${h.toUpperCase().replace("0X", "0x")}?tab=logs`), h);
  assert.equal(txHashIn("send to 0x2aD342e0E8BcEAA2e4E31A29250b0b5800de52a0"), null); // an address isn't a hash
  assert.equal(txHashIn(`${h}ab`), null); // part of something longer
  assert.equal(txHashIn("5.4 usdt"), null);
});

test("polite and chatty requests keep only the purpose", () => {
  assert.equal(parseRequest("I need 1$ for data")?.purpose, "data");
  assert.equal(parseRequest("abeg I need 5000 for fuel")?.purpose, "fuel");
  assert.equal(parseRequest("please can I get 20 for team lunch pls")?.purpose, "team lunch");
  assert.equal(parseRequest("send me 50 for design assets")?.purpose, "design assets");
  assert.equal(parseRequest("2000 diesel")?.purpose, "diesel");
  assert.equal(parseRequest("I need 1$")?.purpose ?? null, null); // no purpose: ask for one
});
