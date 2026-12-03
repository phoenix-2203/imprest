import type { Address, Hex } from "viem";
import type { DatabaseSync } from "node:sqlite";
import { erc20Abi, policyAbi, publicClient, TOKENS } from "./chain.js";
import { config } from "./config.js";
import { loadSession, runAsAgent } from "./altana.js";
import { payX402 } from "./x402pay.js";
import { billUrl, parseBillReceipt } from "./bills.js";
import { requestQuote, reportSwap } from "./textile.js";
import type { Deps } from "./engine.js";
import { readReceipt } from "./receipt.js";
import { confirmOnchain } from "./x402.js";
import { cngnTransfersIn } from "./onchain.js";

/** The engine's dependencies wired to Celo mainnet, Textile and Altana. */
export function liveDeps(db: DatabaseSync): Deps {
  return {
    db,
    bufferNaira: config.minCngnBuffer,
    readReceipt: (bytes) => readReceipt(bytes),
    readTransfers: (hash) => cngnTransfersIn(hash),
    confirmTx: process.env.X402_CONFIRM === "off" ? undefined : (hash) => confirmOnchain(hash),
    isTeam: (wallet) => config.teamWallets.includes(wallet.toLowerCase()),
    async readLimits(policy: Address, staff: Address) {
      const [s, left] = await Promise.all([
        publicClient.readContract({ address: policy, abi: policyAbi, functionName: "staff", args: [staff] }),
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
    run: (business, calls) => runAsAgent(loadSession(business.wallet, business.session_json!), calls),
  };
}
