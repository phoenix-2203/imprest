import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb, now } from "../src/db.js";

test("schema creates and accepts a business, staff and request", () => {
  const db = openDb("/tmp", ":memory:");
  db.prepare("INSERT INTO businesses (name, wallet, owner_token, created_at) VALUES (?, ?, ?, ?)").run("Ade Stores", "0xabc", "ADE123", now());
  db.prepare("INSERT INTO staff (business_id, name, wallet, per_request, daily, invite_token) VALUES (1, 'Tunde', '0xdef', 20000, 30000, 'inv1')").run();
  db.prepare(
    "INSERT INTO requests (business_id, staff_id, amount, purpose, category, status, onchain_id, memo, created_at) VALUES (1, 1, 8000, 'diesel', 'fuel', 'approved', '0x01', '0x02', ?)",
  ).run(now());
  const row = db.prepare("SELECT COUNT(*) AS n FROM requests").get() as { n: number };
  assert.equal(row.n, 1);
});
