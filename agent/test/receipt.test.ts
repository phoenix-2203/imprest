import { test } from "node:test";
import assert from "node:assert/strict";
import { amountsIn, parseReading, judge, referenceIn, fingerprint, evidenceScore, dateFromText, type Reading } from "../src/receipt.js";

const TRANSFER = `MONEY MOVED!\nYou sent ₦27,300 to DANIEL ADEMOLA ADEBAYO\nShare Receipt`;
const FUEL = `ABC FILLING STATION\nIbadan\n28/11/2026\nPMS 18.5L\nTOTAL N 1,800.00\nThank you`;
const adv = { amount: 2000, paidAt: Date.parse("2026-11-28T06:27:00Z") / 1000 };
const reading = (o: Partial<Reading>): Reading => ({ amount: 1800, date: "2026-11-28", payee: "ABC", kind: "receipt", source: "llm", ...o });

test("finds money amounts in OCR text", () => {
  assert.deepEqual(amountsIn(TRANSFER), [27300]);
  assert.ok(amountsIn(FUEL).includes(1800));
});

test("trusts the model's amount only if it is really in the text", () => {
  assert.equal(parseReading('{"amount": 1800, "date": "2026-11-28", "payee": "ABC", "kind": "receipt"}', FUEL).amount, 1800);
  const lied = parseReading('{"amount": 1500, "kind": "receipt"}', FUEL);
  assert.equal(lied.amount, 1800);
  assert.equal(lied.source, "ocr");
  assert.equal(parseReading("not json", TRANSFER).amount, 27300);
});

test("the test from 28 Nov: a ₦27,300 transfer can't retire a ₦2,000 advance by itself; the owner decides", () => {
  const r = parseReading('{"amount": 27300, "payee": "DANIEL ADEMOLA ADEBAYO", "kind": "transfer"}', TRANSFER);
  const v = judge(r, adv, 1500);
  assert.equal(v.action, "review");
  assert.equal((v as any).spent, 1500); // the owner is asked about what the member said
  assert.match((v as any).reason, /I read ₦27,300 on it; they say ₦1,500/);
  const over = judge(r, adv, null);
  assert.equal(over.action, "review"); // more than the advance: the owner decides
  assert.match((over as any).reason, /more than the ₦2,000 advance/);
});

test("the 4 Dec VPS invoice: a misread number never refuses the member", () => {
  // OCR took the invoice number (702774) as the total; the member typed $5.40.
  const v = judge(reading({ amount: 702774, date: "2026-12-04" }), { amount: 5.4, paidAt: Date.parse("2026-12-04T10:00:00Z") / 1000 }, 5.4, "", (n) => `$${n.toLocaleString("en-US")}`);
  assert.equal(v.action, "review");
  assert.equal((v as any).spent, 5.4);
});

test("only a receipt for exactly the advance retires by itself; less goes to the owner", () => {
  const v = judge(reading({ amount: 2000 }), adv, 2000);
  assert.deepEqual(v.action, "retire");
  assert.equal((v as any).spent, 2000);
  assert.equal(judge(reading({ amount: 2000 }), adv, null).action, "retire");
  const less = judge(reading({}), adv, 1800);
  assert.equal(less.action, "review");
  assert.match((less as any).reason, /less than the ₦2,000 advance/);
});

test("unreadable, non-receipts and back-dated receipts go to the owner", () => {
  assert.equal(judge(reading({ amount: null }), adv, 1800).action, "review");
  assert.equal(judge(reading({ kind: "other" }), adv, null).action, "review");
  assert.equal(judge(reading({ date: "2026-11-20" }), adv, null).action, "review");
});

test("reads the receipt's own transaction reference", () => {
  assert.equal(referenceIn("Session ID\n100004251128063012345678901234"), "nibss:100004251128063012345678901234");
  assert.equal(referenceIn("Transaction Ref: OPY-88213XK"), "ref:OPY-88213XK");
  assert.equal(referenceIn("TOTAL N 1,800"), null);
  assert.ok(fingerprint(FUEL));
  assert.equal(fingerprint(FUEL), fingerprint(FUEL.toUpperCase()));
});

test("a photo of just the number goes to the owner, a real receipt passes", () => {
  const bare = "1800";
  const r1 = { amount: 1800, date: null, payee: null, kind: "receipt" as const, source: "ocr" as const };
  assert.equal(judge(r1, adv, null, bare).action, "review");
  assert.ok(evidenceScore(FUEL, reading({})) >= 3);
  const FUEL2 = FUEL.replace("1,800.00", "2,000.00");
  assert.equal(judge(reading({ amount: 2000 }), adv, null, FUEL2).action, "retire");
});

test("₦ read as 8 by OCR: 'You sent 827,300' is ₦27,300", () => {
  const ocrText = "MONEY MOVED!\nYou sent 827,300 to DANIEL ADEMOLA ADEBAYO\nShare Receipt";
  assert.ok(amountsIn(ocrText).includes(27300));
  assert.equal(parseReading("garbled", ocrText).amount, 27300);
  assert.equal(parseReading('{"amount": 27300, "kind": "transfer"}', ocrText).amount, 27300);
  // a real ₦ in the text means no guessing
  assert.equal(parseReading("x", "TOTAL ₦827,300").amount, 827300);
});

const OPAY = `Transaction detail\nOPay\nTo HAZZAN OLAMIDE BARUWA\nN2,000.00\nSuccessful\nTransfer Amount N 2,000.00\nFee N0.00\nSession ID 100033261123181\n138010317821755\nCompletion Time 19:11,Nov 23,2026\nTransaction ID 033edx9va807`;

test("OPay slip without the model: transfer, dated, payee, split session ID", () => {
  const r = parseReading("", OPAY);
  assert.equal(r.kind, "transfer");
  assert.equal(r.date, "2026-11-23");
  assert.equal(r.payee, "HAZZAN OLAMIDE BARUWA");
  assert.equal(r.amount, 2000);
  assert.equal(referenceIn(OPAY), "nibss:100033261123181138010317821755");
  // paid 29 Nov, receipt from 23 Nov: owner review, with the right reason
  const v = judge(r, { amount: 2000, paidAt: Date.parse("2026-11-29T19:45:00Z") / 1000 }, null, OPAY);
  assert.equal(v.action, "review");
  assert.match((v as any).reason, /before the advance/);
});

test("dates in the formats Nigerian receipts use", () => {
  assert.equal(dateFromText("28 Nov 2026"), "2026-11-28");
  assert.equal(dateFromText("Date: 23/11/2026"), "2026-11-23");
  assert.equal(dateFromText("2026-11-28 10:00"), "2026-11-28");
});

test("a cropped slip: amount still read, missing date goes to the owner", () => {
  const cropped = "Transaction detail\nOPay\nTo HAZZAN OLAMIDE BARUWA\n#2,000.00\nSuccessful\nPayment successful Submitted to bank Received by bank";
  const r = parseReading("", cropped);
  assert.equal(r.amount, 2000);
  assert.equal(r.date, null);
  const v = judge(r, adv, null, cropped);
  assert.equal(v.action, "review");
  assert.match((v as any).reason, /date/);
});

test("reads OPay-style dates with ordinals and bare transfer amounts", async () => {
  const { dateFromText, likelyTotal } = await import("../src/receipt.js");
  assert.equal(dateFromText("Successful\nDec 3rd, 2026 02:30:27"), "2026-12-03");
  assert.equal(dateFromText("on 21st Nov 2026"), "2026-11-21");
  assert.equal(likelyTotal("Transfer successful\n1500.00\nThe recipient account is expected to be credited"), 1500);
});
