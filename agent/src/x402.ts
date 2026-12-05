import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomBytes } from "node:crypto";
import { getAddress, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const run = promisify(execFile);
const CHAINSTACK = "https://gateway.usebuy.ai/chainstack/celo";
const CELO_CHAIN_ID = 42220;
/** Most Imprest pays for one check: $0.02 in USD₮ (6 decimals). The route asks $0.01. */
const MAX_UNITS = 20_000n;

type Offer = {
  scheme: string;
  network: string;
  maxAmountRequired: string;
  payTo: string;
  asset: string;
  maxTimeoutSeconds?: number;
  extra?: { name?: string; version?: string };
};

/**
 * Signs an x402 "exact" payment (an EIP-3009 transferWithAuthorization of the offered token) with
 * Imprest's own small x402 wallet. Only the signature leaves the server; the gateway settles it and
 * pays the gas. Exported for tests.
 */
export async function signExactPayment(key: Hex, offer: Offer, nowSec = Math.floor(Date.now() / 1000)) {
  const account = privateKeyToAccount(key);
  const value = BigInt(offer.maxAmountRequired);
  if (value > MAX_UNITS) throw new Error(`x402 price ${value} is above the ${MAX_UNITS} cap`);
  const authorization = {
    from: account.address,
    to: getAddress(offer.payTo),
    value: value.toString(),
    validAfter: String(nowSec - 60),
    validBefore: String(nowSec + (offer.maxTimeoutSeconds ?? 60)),
    nonce: `0x${randomBytes(32).toString("hex")}` as Hex,
  };
  const signature = await account.signTypedData({
    domain: { name: offer.extra?.name ?? "Tether USD", version: offer.extra?.version ?? "1", chainId: CELO_CHAIN_ID, verifyingContract: getAddress(offer.asset) },
    types: {
      TransferWithAuthorization: [
        { name: "from", type: "address" },
        { name: "to", type: "address" },
        { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" },
        { name: "validBefore", type: "uint256" },
        { name: "nonce", type: "bytes32" },
      ],
    },
    primaryType: "TransferWithAuthorization",
    message: { ...authorization, value, validAfter: BigInt(authorization.validAfter), validBefore: BigInt(authorization.validBefore) },
  });
  const payment = { x402Version: 1, scheme: "exact", network: offer.network, payload: { signature, authorization } };
  return Buffer.from(JSON.stringify(payment)).toString("base64");
}

/** The same paid call without the buy CLI: ask, read the 402 offer for USD₮, pay it from X402_KEY, ask again. */
async function paidRpcInProcess(key: Hex, body: string, f: typeof fetch = fetch): Promise<unknown> {
  const headers = { "content-type": "application/json" };
  const first = await f(CHAINSTACK, { method: "POST", headers, body });
  if (first.status !== 402) {
    if (first.ok) return first.json();
    throw new Error(`Chainstack on buy answered ${first.status}`);
  }
  const challenge = (await first.json()) as { accepts?: Offer[] };
  const token = (process.env.BUY_TOKEN || "USDT").toUpperCase();
  const want = token === "USDC" ? "0xceba9300f2b948710d2653dd7b07f33a8b32118c" : "0x48065fbbe25f71c9282ddf5e1cd6d6a887483d5e";
  const offer = challenge.accepts?.find((o) => o.scheme === "exact" && o.network === "celo" && o.asset.toLowerCase() === want);
  if (!offer) throw new Error(`no ${token} offer in the 402 challenge`);
  const paid = await f(CHAINSTACK, { method: "POST", headers: { ...headers, "X-PAYMENT": await signExactPayment(key, offer) }, body });
  if (!paid.ok) throw new Error(`payment refused (${paid.status}): ${(await paid.text()).replace(/"accepts":\[.*?\]\]?,?/s, "").slice(-300)}`);
  return paid.json();
}

/**
 * One JSON-RPC batch on Celo through Chainstack on buy, paid per request ($0.01) in USD₮ over x402.
 * With X402_KEY set (servers), Imprest signs the payment itself; otherwise the buy CLI pays from its
 * keychain wallet (a developer's machine). Up to 2000 calls fit in one paid request.
 */
export async function paidRpc(calls: { method: string; params: unknown[] }[]): Promise<any[]> {
  const body = JSON.stringify(calls.map((c, i) => ({ jsonrpc: "2.0", id: i + 1, ...c })));
  let json: any;
  const key = process.env.X402_KEY as Hex | undefined;
  if (key) json = await paidRpcInProcess(key, body);
  else {
    const { stdout } = await run(
      "buy",
      ["curl", "--token", process.env.BUY_TOKEN || "USDT", "--max-amount", "0.02", "-X", "POST", CHAINSTACK, "-H", "content-type: application/json", "-d", body],
      { timeout: 60_000, maxBuffer: 2_000_000 },
    );
    json = JSON.parse(stdout.slice(stdout.search(/[\[{]/)));
  }
  const list = Array.isArray(json) ? json : [json];
  return list.sort((a, b) => a.id - b.id).map((r) => r.result);
}

/** True when the transaction is mined and succeeded, checked independently of our own RPC. */
export async function confirmOnchain(hash: string): Promise<boolean> {
  // Give the transaction a few seconds to land, so the paid check doesn't come back empty.
  await new Promise((r) => setTimeout(r, Number(process.env.X402_DELAY_MS ?? 6000)));
  const [receipt] = await paidRpc([{ method: "eth_getTransactionReceipt", params: [hash] }]);
  return receipt?.status === "0x1";
}

/** The address Imprest's x402 checks are paid from (fund it with a little USD₮ on Celo). */
export const x402Address = () => (process.env.X402_KEY ? privateKeyToAccount(process.env.X402_KEY as Hex).address : null);

type Db = { prepare(sql: string): { all(...a: unknown[]): unknown[]; run(...a: unknown[]): unknown } };

/**
 * Confirms every transaction not checked yet, in ONE paid call: up to 2000 receipts for $0.01.
 * Runs at start-up and every few minutes, so past transactions (and any whose own check failed,
 * e.g. while the x402 wallet was empty) get checked too. A hash Celo doesn't know after an hour
 * is marked not confirmed, so it isn't paid for again and again.
 */
export async function checkUnverified(db: Db, rpc = paidRpc, nowSec = Math.floor(Date.now() / 1000)): Promise<{ checked: number; confirmed: number }> {
  const rows = db
    .prepare("SELECT hash, created_at FROM txlog WHERE verified IS NULL AND hash LIKE '0x%' AND length(hash) = 66 AND created_at < ? ORDER BY created_at LIMIT 2000")
    .all(nowSec - 60) as { hash: string; created_at: number }[];
  if (!rows.length) return { checked: 0, confirmed: 0 };
  const receipts = await rpc(rows.map((r) => ({ method: "eth_getTransactionReceipt", params: [r.hash] })));
  let confirmed = 0;
  rows.forEach((r, i) => {
    const rc = receipts[i] as { status?: string } | null | undefined;
    if (rc?.status) {
      const ok = rc.status === "0x1";
      if (ok) confirmed++;
      db.prepare("UPDATE txlog SET verified = ? WHERE hash = ?").run(ok ? 1 : 0, r.hash);
    } else if (r.created_at < nowSec - 3600) db.prepare("UPDATE txlog SET verified = 0 WHERE hash = ?").run(r.hash);
  });
  console.log(`[x402] checked ${rows.length} past transaction${rows.length === 1 ? "" : "s"} in one call via Chainstack on buy ($0.01 USD₮): ${confirmed} confirmed`);
  return { checked: rows.length, confirmed };
}
