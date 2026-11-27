import { test } from "node:test";
import assert from "node:assert/strict";
import { agentPermissions } from "../src/permissions.js";
import { TOKENS, TEXTILE_REACTOR } from "../src/chain.js";

test("the agent may only convert and pay through the policy, never set staff or move tokens", () => {
  const policy = "0x1111111111111111111111111111111111111111";
  const p = agentPermissions(policy, 50);
  const sigs = p.calls.map((c: any) => `${c.to}:${c.signature ?? "*"}`);
  assert.deepEqual(sigs, [
    `${TOKENS.USDT}:approve(address,uint256)`,
    `${TEXTILE_REACTOR}:*`,
    `${policy}:disburse(bytes32,address,uint128,bytes32)`,
    `${policy}:retire(bytes32,uint128,bytes32)`,
  ]);
  assert.ok(!sigs.some((s) => s.includes("setStaff") || s.includes("transfer")));
  assert.equal(p.spend[0].limit, 50_000_000n);
  assert.equal(p.spend[0].token, TOKENS.USDT);
});
