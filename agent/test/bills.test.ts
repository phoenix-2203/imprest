import { test } from "node:test";
import assert from "node:assert/strict";
import { parseBill, billUrl, describeBill, parseBillReceipt } from "../src/bills.js";

test("reads airtime the way people type it", () => {
  assert.deepEqual(parseBill("airtime 1000 mtn 08031234567"), { kind: "airtime", serviceID: "mtn", amount: 1000, phone: "08031234567" });
  assert.deepEqual(parseBill("recharge 0803 123 4567 glo 500"), { kind: "airtime", serviceID: "glo", amount: 500, phone: "08031234567" });
  assert.deepEqual(parseBill("airtime 2k 9mobile +2348091234567"), { kind: "airtime", serviceID: "etisalat", amount: 2000, phone: "08091234567" });
  assert.ok("error" in (parseBill("airtime 1000 08031234567") as any));
});

test("reads prepaid electricity", () => {
  assert.deepEqual(parseBill("light 5000 ibadan meter 45012345678"), { kind: "electricity", serviceID: "ibadan-electric", amount: 5000, meter: "45012345678" });
  assert.ok("error" in (parseBill("nepa token 3000 45012345678") as any));
  assert.equal(parseBill("8000 diesel for gen"), null);
});

test("builds the AbaPay request and a readable description", () => {
  const b = parseBill("light 5000 ikeja meter 45012345678") as any;
  assert.match(billUrl(b), /serviceID=ikeja-electric.*billersCode=45012345678.*variation_code=prepaid/);
  assert.match(describeBill(b), /₦5,000 electricity \(ikeja\) for meter 45012345678/);
});

test("reads AbaPay's receipt, including a meter token", () => {
  const r = parseBillReceipt({ success: true, status: "SUCCESS", request_id: "r1", tx_hash: "0xab", token: "1234-5678-9012" });
  assert.equal(r.ok, true);
  assert.equal(r.token, "1234-5678-9012");
});
