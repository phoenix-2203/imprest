import { encodeFunctionData, type Address, type Hex } from "viem";
import { erc20Abi, TEXTILE_REACTOR } from "./chain.js";

const API = "https://api.textilecredit.com/v2";

export type Call = { to: Address; data: Hex; value: bigint };

export type FirmQuote = {
  rfqId: string;
  claimToken: string;
  takerPays: bigint; // USD₮ that leaves the float, fee included
  buyAmount: bigint; // cNGN that arrives
  rateRay: bigint;
  expiresAt: number; // ms
  reactor: Address;
  swap: Call;
};

type Fetch = typeof fetch;

/**
 * Asks Textile's makers for a firm price to buy exactly `buyAmount` cNGN with USD₮,
 * for the business's Altana wallet as taker. A partner API key replaces the taker's
 * signed proof, which a smart wallet can't give for an off-chain check.
 */
export async function requestQuote(
  opts: { apiKey: string; taker: Address; sellToken: Address; buyToken: Address } & ({ buyAmount: bigint; sellAmount?: never } | { sellAmount: bigint; buyAmount?: never }),
  f: Fetch = fetch,
): Promise<FirmQuote> {
  const res = await f(`${API}/rfq/request`, {
    method: "POST",
    headers: { Authorization: `Bearer ${opts.apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      chainId: 42220,
      sellToken: opts.sellToken,
      buyToken: opts.buyToken,
      // Exact output (pay a member exactly this much) or exact input (sell exactly what came back).
      ...(opts.sellAmount != null ? { sellAmount: opts.sellAmount.toString() } : { buyAmount: opts.buyAmount!.toString() }),
      taker: opts.taker,
    }),
    signal: AbortSignal.timeout(75_000),
  });
  const body = (await res.json()) as any;
  if (!res.ok) throw new Error(`Textile ${res.status}: ${JSON.stringify(body?.error ?? body)}`);
  return parseQuote(body);
}

export function parseQuote(body: any): FirmQuote {
  const d = body?.data;
  if (!d || d.status !== "quoted") throw new Error(`Textile gave no quote: ${d?.status ?? "unknown"} ${d?.reason ?? ""}`.trim());
  const q = d.quote;
  const swap = d.transactions?.swap;
  if (!swap) throw new Error("Textile quote has no swap transaction");
  const reactor = q.reactor as Address;
  if (reactor.toLowerCase() !== TEXTILE_REACTOR.toLowerCase()) {
    throw new Error(`Unexpected reactor ${reactor}; refusing to approve an unknown contract`);
  }
  if ((swap.to as string).toLowerCase() !== reactor.toLowerCase()) throw new Error("Swap target is not the reactor");
  return {
    rfqId: d.rfqId,
    claimToken: d.claimToken,
    takerPays: BigInt(q.takerPays),
    buyAmount: BigInt(q.buyAmount),
    rateRay: BigInt(q.rateRay),
    expiresAt: Date.parse(q.expiresAt),
    reactor,
    swap: { to: swap.to, data: swap.data, value: BigInt(swap.value ?? 0) },
  };
}

/**
 * The calls one atomic Altana batch runs: approve exactly what the quote takes, swap,
 * then reset the approval to zero so no allowance is left standing on the reactor.
 * Atomic, so there is no approve-then-swap race the Textile docs warn about.
 */
export function conversionCalls(q: FirmQuote, sellToken: Address): Call[] {
  return [
    { to: sellToken, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [q.reactor, q.takerPays] }), value: 0n },
    q.swap,
    { to: sellToken, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [q.reactor, 0n] }), value: 0n },
  ];
}

/** Tells Textile the fill landed, so it reconciles the quote and frees the maker's liquidity. */
export async function reportSwap(apiKey: string, rfqId: string, txHash: Hex, f: Fetch = fetch): Promise<void> {
  await f(`${API}/rfq/${rfqId}/submit`, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ txHash }),
  }).catch(() => undefined);
}
