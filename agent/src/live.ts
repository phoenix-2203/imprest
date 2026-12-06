import { inLine } from "./queue.js";
import type { Address, Hex } from "viem";
import type { DatabaseSync } from "node:sqlite";
import { erc20Abi, policyAbi, publicClient, teamAbi, TOKENS } from "./chain.js";
import { config } from "./config.js";
import { loadSession, runAsAgent } from "./altana.js";
import { payX402 } from "./x402pay.js";
import { billUrl, parseBillReceipt } from "./bills.js";
import { requestQuote, reportSwap } from "./textile.js";
import type { Deps } from "./engine.js";
import type { SweepDeps } from "./sweep.js";
import { readReceipt } from "./receipt.js";
import { confirmOnchain } from "./x402.js";
import { cngnTransfersIn } from "./onchain.js";

const teamCache = new Map<string, boolean>();
/** Is this rules contract a v2 team? (It has teamDailyCap; v1 policies have floatDailyCap.) */
async function isTeam(policy: Address): Promise<boolean> {
  const k = policy.toLowerCase();
  if (!teamCache.has(k)) {
    const ok = await publicClient.readContract({ address: policy, abi: teamAbi, functionName: "teamDailyCap" }).then(() => true, () => false);
    teamCache.set(k, ok);
  }
  return teamCache.get(k)!;
}

/** The engine's dependencies wired to Celo mainnet, Textile and Altana. */
export function liveDeps(db: DatabaseSync): Deps {
  return {
    db,
    bufferNaira: config.minCngnBuffer,
    readReceipt: (bytes) => readReceipt(bytes),
    readTransfers: (hash, token, decimals) => cngnTransfersIn(hash, token, decimals),
    quoteFor: (taker, token, buyUnits) => requestQuote({ apiKey: config.textileApiKey(), taker, sellToken: TOKENS.USDT, buyToken: token, buyAmount: buyUnits }),
    confirmTx: process.env.X402_CONFIRM === "off" ? undefined : (hash) => confirmOnchain(hash),
    isTeam: (wallet) => config.teamWallets.includes(wallet.toLowerCase()),
    async readLimits(policy: Address, staff: Address) {
      // v1 rules (ImprestPolicy) call members `staff`; v2 teams (ImprestTeam) call them `members`, same fields.
      const v2 = await isTeam(policy);
      const [s, left] = await Promise.all([
        v2
          ? publicClient.readContract({ address: policy, abi: teamAbi, functionName: "members", args: [staff] })
          : publicClient.readContract({ address: policy, abi: policyAbi, functionName: "staff", args: [staff] }),
        publicClient.readContract({ address: policy, abi: policyAbi, functionName: "remainingToday", args: [staff] }),
      ]);
      const [active, openAdvances, maxOpen, , perRequestCap] = s;
      return { active, openAdvances, maxOpen, perRequestUnits: perRequestCap, dailyLeft: left[0], floatLeft: left[1] };
    },
    cngnBalance: (wallet) => publicClient.readContract({ address: TOKENS.cNGN, abi: erc20Abi, functionName: "balanceOf", args: [wallet] }),
    quote: (taker, buyAmount) =>
      requestQuote({ apiKey: config.textileApiKey(), taker, sellToken: TOKENS.USDT, buyToken: TOKENS.cNGN, buyAmount }),
    reportSwap: (q, tx: Hex) => reportSwap(config.textileApiKey(), q.rfqId, tx),
    payBill: !config.bills ? undefined : async (business, bill) => {
      // Never pay more than $1 per ₦700 of face value (AbaPay quotes about $1 per ₦1,350).
      const maxUnits = BigInt(Math.ceil((bill.amount / 700) * 1e6));
      const { status, body, text } = await payX402(loadSession(business.wallet, business.session_json!), billUrl(bill), TOKENS.USDT, maxUnits);
      console.log(`[bill] AbaPay answered ${status}: ${text.slice(0, 200)}`);
      if (status !== 200) throw new Error(`AbaPay: ${status} ${body?.error ?? body?.message ?? ""}`.trim());
      return parseBillReceipt(body);
    },
    run: (business, calls) => inLine(`wallet:${business.wallet.toLowerCase()}`, () => runAsAgent(loadSession(business.wallet, business.session_json!), calls)),
  };
}

/** What the swap-back sweep needs, wired to Celo, Textile and Altana (the bot adds owner messages). */
export function liveSweepDeps(db: DatabaseSync): SweepDeps {
  return {
    db,
    balanceOf: (token, wallet) => publicClient.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [wallet] }),
    quoteSell: (taker, token, sellUnits) => requestQuote({ apiKey: config.textileApiKey(), taker, sellToken: token, buyToken: TOKENS.USDT, sellAmount: sellUnits }),
    run: (business, calls) => inLine(`wallet:${business.wallet.toLowerCase()}`, () => runAsAgent(loadSession(business.wallet, business.session_json!), calls)),
    reportSwap: (q, tx: Hex) => reportSwap(config.textileApiKey(), q.rfqId, tx),
    publicUrl: config.publicUrl,
  };
}
