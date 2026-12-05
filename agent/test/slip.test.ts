import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb, now } from "../src/db.js";
import { records, recordsCsv, slipHtml, viewerFor } from "../src/slip.js";

function world() {
  const db = openDb("/tmp", ":memory:");
  db.prepare("INSERT INTO businesses (name, wallet, policy, owner_token, created_at, version) VALUES ('Night Team', '0x00000000000000000000000000000000000000b1', '0x00000000000000000000000000000000000000c1', 'own', ?, 2)").run(now());
  db.prepare("INSERT INTO staff (business_id, name, wallet, per_request, daily, invite_token, currency) VALUES (1, 'Ana', '0x00000000000000000000000000000000000000a1', 20, 50, 'ana', 'wBRL')").run();
  db.prepare("INSERT INTO staff (business_id, name, wallet, per_request, daily, invite_token, currency) VALUES (1, 'Bo', '0x00000000000000000000000000000000000000a2', 20, 50, 'bo', 'USDT')").run();
  const ins = db.prepare("INSERT INTO requests (business_id, staff_id, amount, purpose, category, status, onchain_id, memo, created_at, currency, usd_cost, paid_at, pay_tx, receipt_amount, retired_at, retire_tx, receipt_ref) VALUES (1, ?, ?, ?, 'other', ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const t = now();
  ins.run(1, 120, "domain", "retired", "x1", t, "wBRL", 21.8, t, "0x" + "1".repeat(64), 112, t, "0x" + "2".repeat(64), "tx:0x" + "3".repeat(64));
  ins.run(2, 10, "lunch", "paid", "x2", t, "USDT", 10, t, "0x" + "4".repeat(64), null, null, null, null);
  ins.run(1, 1500, "feeding", "retired", "x3", t, null, null, t, "0x" + "5".repeat(64), 1500, t, "0x" + "6".repeat(64), null);
  return db;
}

test("the owner's record has every member; a member's has only their own", () => {
  const db = world();
  assert.equal(records(db, viewerFor(db, "own")!).length, 3);
  const ana = records(db, viewerFor(db, "ana")!);
  assert.deepEqual(ana.map((r) => r.purpose), ["domain", "feeding"]);
  assert.equal(viewerFor(db, "nobody"), null);
});

test("the CSV gives each row its own currency, cost, change and Celo links", () => {
  const db = world();
  const csv = recordsCsv(records(db, viewerFor(db, "own")!), "https://imprest.example", "own");
  const lines = csv.trim().split("\n");
  assert.equal(lines.length, 4);
  assert.match(lines[1], /Ana,.*domain,other,wBRL,120,21.8,Paid · receipt in,112,8,/);
  assert.match(lines[1], /0x3{64}/); // the vendor payment that proved it
  assert.match(lines[3], /feeding,other,cNGN,1500/); // old naira row stays naira
  assert.match(lines[2], /https:\/\/imprest.example\/slip\/own\/2/);
});

test("a receipt shows the amount, the dollar cost, the rate, the proof and the change", () => {
  const db = world();
  const v = viewerFor(db, "ana")!;
  const html = slipHtml(records(db, v, 1)[0], v, "ana");
  assert.match(html, /R\$120/);
  assert.match(html, /Cost the group \$21.80/);
  assert.match(html, /rate: \$1 = R\$5.5/);
  assert.match(html, /Money to give back<\/th><td>R\$8/);
  assert.doesNotMatch(html, /contract|retire|float|USD₮/i); // plain words only
  assert.match(html, /#eventlog/);
  assert.doesNotMatch(html, /see the photo/); // only the owner gets the photo link
});

test("the statement lists every payout with totals, and only the member's own for a member", async () => {
  const { statementHtml } = await import("../src/slip.js");
  const db = world();
  const own = viewerFor(db, "own")!;
  const html = statementHtml(records(db, own), own, "own");
  assert.match(html, /All members/);
  assert.match(html, /<b>3<\/b><span>payouts/);
  assert.match(html, /\$31.80/); // 21.80 + 10 in team-era dollars; the old naira row isn't counted in dollars
  const ana = viewerFor(db, "ana")!;
  assert.doesNotMatch(statementHtml(records(db, ana), ana, "ana"), /lunch/);
});
