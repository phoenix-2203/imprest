import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeFunctionData } from "viem";
import { parseQuote, conversionCalls } from "../src/textile.js";
import { erc20Abi, TEXTILE_REACTOR, TOKENS } from "../src/chain.js";

const fixture = (reactor: string = TEXTILE_REACTOR) => ({
  data: {
    rfqId: "rfq_1",
    claimToken: "rfqc_1",
    status: "quoted",
    quote: {
      takerPays: "6200000",
      buyAmount: "9000000000",
      rateRay: "1451612903225806451612903225806",
      expiresAt: new Date(Date.now() + 30_000).toISOString(),
      reactor,
    },
    transactions: { swap: { to: reactor, data: "0xdeadbeef", value: "0", chainId: 42220 } },
  },
});

test("parses a firm quote", () => {
  const q = parseQuote(fixture());
  assert.equal(q.takerPays, 6_200_000n);
  assert.equal(q.buyAmount, 9_000_000_000n);
});

test("refuses a quote that points at an unknown contract", () => {
  assert.throws(() => parseQuote(fixture("0x000000000000000000000000000000000000dEaD")), /Unexpected reactor/);
});

test("refuses no_quote", () => {
  assert.throws(() => parseQuote({ data: { status: "no_quote", reason: "no_liquidity" } }), /no_quote/);
});

test("batch approves exactly takerPays, swaps, then resets the allowance", () => {
  const calls = conversionCalls(parseQuote(fixture()), TOKENS.USDT);
  assert.equal(calls.length, 3);
  const first = decodeFunctionData({ abi: erc20Abi, data: calls[0].data });
  assert.deepEqual(first.args, [TEXTILE_REACTOR, 6_200_000n]);
  assert.equal(calls[1].data, "0xdeadbeef");
  const last = decodeFunctionData({ abi: erc20Abi, data: calls[2].data });
  assert.deepEqual(last.args, [TEXTILE_REACTOR, 0n]);
});
