import { test } from "node:test";
import assert from "node:assert/strict";
import { parseChallenge, pickRequirement, payX402 } from "../src/x402pay.js";

const URL_ = "https://agents.abapays.com/api/pay/x402?serviceCategory=AIRTIME&serviceID=mtn&amount=100&phone=08031234567";
const USDT = "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e";
const opt = (asset: string, name: string, network = "eip155:42220") => ({
  scheme: "exact", network, amount: "74260", maxAmountRequired: "74260", resource: URL_, description: "AbaPay AIRTIME payment", mimeType: "application/json",
  payTo: "0x5df8aE2B963165b735B18Ca86B1ea448d2AA032C", maxTimeoutSeconds: 86400, asset, extra: { name, version: name === "USDC" ? "2" : "1", primaryType: "TransferWithAuthorization" },
});
// Shape of AbaPay's real 402 (2026-11-29): USDC first, then USD₮, USD₮0, then USDC on Base.
const CHALLENGE = {
  x402Version: 2, error: "Payment required",
  resource: { url: URL_, description: "AbaPay AIRTIME payment", mimeType: "application/json" },
  accepts: [opt("0xceba9300f2b948710d2653dd7b07f33a8b32118c", "USDC"), opt(USDT.toLowerCase(), "Tether USD"), opt("0xd2ab3c9a02dbbab236bfec45d1d755df4267f771", "Tether America USD"), opt("0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", "USD Coin", "eip155:8453")],
};

test("reads the challenge from the header, from a JSON body, and not from plain text", () => {
  const header = Buffer.from(JSON.stringify(CHALLENGE)).toString("base64");
  assert.equal(parseChallenge(header, "Payment required")?.accepts.length, 4);
  assert.equal(parseChallenge(null, JSON.stringify(CHALLENGE))?.accepts.length, 4);
  assert.equal(parseChallenge(null, "Payment required"), null);
});

test("picks USD₮ on Celo (not the USDC listed first) and refuses an inflated price", () => {
  const c = parseChallenge(null, JSON.stringify(CHALLENGE))!;
  const req: any = pickRequirement(c, URL_, USDT, 200_000n);
  assert.equal(req.asset.toLowerCase(), USDT.toLowerCase());
  assert.equal(req.amount, "74260");
  assert.equal(req.resource.url, URL_);
  assert.equal(req.maxAmountRequired, undefined);
  assert.throws(() => pickRequirement(c, URL_, USDT, 50_000n), /above the most allowed/);
});

test("a plain-text 402 is reported, not a JSON crash", async () => {
  const f = (async () => new Response("Payment required", { status: 402, headers: { "content-type": "text/plain" } })) as typeof fetch;
  await assert.rejects(payX402({} as any, URL_, USDT, 1_000_000n, f), /no readable payment options .*Payment required/);
});
