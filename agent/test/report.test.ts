import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb, type Business } from "../src/db.js";
import { buildBook, bookCsv, bookHtml } from "../src/report.js";

test("month book totals retired, change and open advances", () => {
  const db = openDb("/tmp", ":memory:");
  db.prepare("INSERT INTO businesses (name, wallet, owner_token, created_at) VALUES ('Ade Stores', '0xb', 'tok', 0)").run();
  db.prepare("INSERT INTO staff (business_id, name, wallet, per_request, daily, invite_token) VALUES (1, 'Tunde', '0xa', 20000, 30000, 'i1')").run();
  const t = Date.parse("2026-12-03T10:00:00Z") / 1000;
  const ins = db.prepare(
    "INSERT INTO requests (business_id, staff_id, amount, purpose, category, status, onchain_id, memo, created_at, paid_at, receipt_amount, retired_at, pay_tx) VALUES (1, 1, ?, ?, ?, ?, ?, '0x', ?, ?, ?, ?, '0xpay')",
  );
  ins.run(8000, "diesel, gen", "fuel", "retired", "0x1", t, t, 7500, t + 3600);
  ins.run(2500, "transport", "transport", "paid", "0x2", t, t + 60, null, null);
  ins.run(9999, "november", "other", "retired", "0x3", t, Date.parse("2026-11-30T10:00:00Z") / 1000, 9999, t); // other month
  const b = db.prepare("SELECT * FROM businesses WHERE id = 1").get() as Business;
  const book = buildBook(db, b, "2026-12");
  assert.equal(book.lines.length, 2);
  assert.deepEqual(book.totals, { advanced: 10500, spent: 7500, changeDue: 500, forgiven: 0, owedToMembers: 0, unretired: 2500, unretiredCount: 1 });
  assert.equal(book.byCategory.fuel, 7500);
  const csv = bookCsv(book);
  assert.match(csv, /"diesel, gen"/);
  assert.match(bookHtml(book, "x.csv"), /Still open/);
});
