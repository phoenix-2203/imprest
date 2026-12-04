import type { Address } from "viem";
import { TEXTILE_REACTOR, TOKENS } from "./chain.js";
import { CURRENCIES, units } from "./currencies.js";

/**
 * The agent's whole authority over a business's float, as an Altana session.
 * Enforced on chain by the wallet: anything else reverts.
 *
 *  - USD₮ approve + the Textile reactor: convert dollars to cNGN, capped per day in USD₮.
 *  - ImprestPolicy.disburse / retire: pay staff and close advances. Who and how much is
 *    the policy contract's job (registered staff, per-person and float daily caps).
 *  - Nothing else: not setStaff, not transfers, not the cNGN token directly.
 */
export function agentPermissions(policy: Address, usdtPerDay: number) {
  return {
    calls: [
      { to: TOKENS.USDT, signature: "approve(address,uint256)" },
      { to: TEXTILE_REACTOR },
      { to: policy, signature: "disburse(bytes32,address,uint128,bytes32)" },
      { to: policy, signature: "retire(bytes32,uint128,bytes32)" },
    ],
    spend: [{ token: TOKENS.USDT, limit: BigInt(Math.round(usdtPerDay * 1_000_000)), period: "day" as const }],
  };
}

export const SESSION_DAYS = 30;

/**
 * v2 teams: the float swaps on Textile itself (so Textile sees its own dollars when it quotes) and
 * the team contract measures what that cost between `mark` and `advance`.
 *  - USD₮ approve + the Textile reactor: buy the member's currency, capped per day in USD₮.
 *  - ImprestTeam.mark / advance / retire: who, how much and in what is the contract's job.
 *  - Each payout currency's approve (returns): money a member sends back is sold for USD₮ on Textile.
 *    Capped per day at the USD₮ cap converted at today's rate (`perUsd`); the wallet revokes every
 *    approval at the end of the batch and counts the real balance drop against the cap.
 *  - Nothing else: not setMember, not transfers.
 */
export function teamPermissions(team: Address, usdtPerDay: number, perUsd: Record<string, number | null | undefined> = {}) {
  const local = Object.entries(CURRENCIES)
    .filter(([code]) => code !== "USDT")
    .flatMap(([code, c]) => {
      const rate = perUsd[code];
      if (!rate || !(rate > 0)) return [];
      return [{ token: c.address, limit: units(code, Math.floor(usdtPerDay * rate)) }];
    });
  return {
    calls: [
      { to: TOKENS.USDT, signature: "approve(address,uint256)" },
      { to: TEXTILE_REACTOR },
      { to: team, signature: "mark(address)" },
      { to: team, signature: "advance(bytes32,address,address,uint128,uint128,bytes32)" },
      { to: team, signature: "retire(bytes32,uint128,bytes32)" },
      ...local.map((l) => ({ to: l.token, signature: "approve(address,uint256)" })),
    ],
    spend: [
      { token: TOKENS.USDT, limit: BigInt(Math.round(usdtPerDay * 1_000_000)), period: "day" as const },
      ...local.map((l) => ({ token: l.token, limit: l.limit, period: "day" as const })),
    ],
  };
}
