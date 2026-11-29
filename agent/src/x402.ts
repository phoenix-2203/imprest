import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const CHAINSTACK = "https://gateway.usebuy.ai/chainstack/celo";

/**
 * One JSON-RPC batch on Celo through Chainstack on buy, paid per request ($0.01) in USD₮
 * over x402 from Imprest's buy wallet. Up to 2000 calls fit in one paid request.
 */
export async function paidRpc(calls: { method: string; params: unknown[] }[]): Promise<any[]> {
  const body = JSON.stringify(calls.map((c, i) => ({ jsonrpc: "2.0", id: i + 1, ...c })));
  const { stdout } = await run(
    "buy",
    ["curl", "--token", process.env.BUY_TOKEN || "USDT", "--max-amount", "0.02", "-X", "POST", CHAINSTACK, "-H", "content-type: application/json", "-d", body],
    { timeout: 60_000, maxBuffer: 2_000_000 },
  );
  const json = JSON.parse(stdout.slice(stdout.search(/[\[{]/)));
  const list = Array.isArray(json) ? json : [json];
  return list.sort((a, b) => a.id - b.id).map((r) => r.result);
}

/** True when the transaction is mined and succeeded, checked independently of our own RPC. */
export async function confirmOnchain(hash: string): Promise<boolean> {
  const [receipt] = await paidRpc([{ method: "eth_getTransactionReceipt", params: [hash] }]);
  return receipt?.status === "0x1";
}
