import { keccak256, toHex, type Hex } from "viem";

export const CATEGORIES = ["fuel", "transport", "supplies", "repairs", "food", "utilities", "other"] as const;
export type Category = (typeof CATEGORIES)[number];

const KEYWORDS: Record<Exclude<Category, "other">, string[]> = {
  fuel: ["diesel", "petrol", "fuel", "gas", "pms", "ago", "generator", "gen"],
  transport: ["transport", "bus", "uber", "bolt", "okada", "keke", "taxi", "fare", "delivery", "dispatch", "flight", "train", "travel", "ticket", "parking"],
  supplies: ["paper", "printer", "ink", "toner", "stationery", "supplies", "bags", "nylon", "pen", "biro", "headphones", "keyboard", "mouse", "monitor", "laptop", "equipment", "gear", "assets", "swag", "merch", "banner"],
  repairs: ["repair", "fix", "plumber", "electrician", "mechanic", "service", "spare", "design", "designer", "freelancer", "venue", "booth"],
  food: ["food", "lunch", "dinner", "breakfast", "coffee", "water", "drinks", "snacks", "refreshment", "meal", "pizza"],
  utilities: ["nepa", "light", "electricity", "token", "data", "airtime", "recharge", "internet", "domain", "hosting", "server", "subscription", "software", "saas", "license", "api", "cloud", "vps", "gpu"],
};

export type ParsedRequest = { amount: number; purpose: string; category: Category };

/**
 * Reads a request typed the way people actually type them:
 * "8000 diesel for gen", "₦8,000 for printer ink", "R$120 design assets", "diesel 8k".
 */
export function parseRequest(text: string): ParsedRequest | null {
  // Currency signs and names in any of the payout currencies: "R$120", "$20", "Rp 50000", "8000 naira".
  const cleaned = text
    .replace(/(?:COL\$|AR\$|MX\$|R\$|US\$|\$|₦|₮)|\bRp(?=\s?\d)|,/gi, "")
    .replace(/\b(?:naira|ngn|cngn|usd|usdt|dollars?|reais|real|brl|wbrl|rupiah|idr|idrx|pesos?|mxn|wmxn|ars|wars|cop|wcop)\b/gi, "")
    .trim();
  const m = cleaned.match(/(\d+(?:\.\d+)?)\s*(k)?\b/i);
  if (!m) return null;
  let amount = Number(m[1]);
  if (m[2]) amount *= 1000;
  if (!Number.isFinite(amount) || amount <= 0) return null;
  // "I need 1$ for data", "abeg send 5000 for fuel", "please can I get 20 for lunch": the purpose is "data", "fuel", "lunch".
  const purpose = cleaned
    .replace(m[0], "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(?:(?:hi|hello|hey|abeg|please|pls|plz|kindly|sir|ma)[,!.]?\s+)*/i, "")
    .replace(/^(?:i\s+(?:need|want|would like|wan)|i'?d like|can i (?:get|have)|could i (?:get|have)|(?:can you |could you )?(?:send|give)(?: me)?|need|request(?:ing)?)\s*/i, "")
    .replace(/^(?:for|on)\s+/i, "")
    .replace(/\s+(?:please|pls|plz|abeg)$/i, "")
    .trim();
  if (!purpose) return null;
  return { amount: Math.round(amount * 100) / 100, purpose, category: categorize(purpose) };
}

export function categorize(purpose: string): Category {
  const words = purpose.toLowerCase();
  for (const [cat, keys] of Object.entries(KEYWORDS) as [Category, string[]][]) {
    if (keys.some((k) => new RegExp(`\\b${k}\\b`).test(words))) return cat;
  }
  return "other";
}

export type Limits = {
  perRequest: number;
  dailyLeft: number; // what's left for this person today
  floatLeft: number; // what's left for the whole float today
  openAdvances: number;
  maxOpen: number;
  active: boolean;
};

export type Verdict =
  | { ok: true; needsOwner: boolean }
  | { ok: false; reason: string };

/** Same checks the contract makes, run first so staff get a clear answer instead of a revert. */
export function check(amount: number, limits: Limits, approvalOver: number, money: (n: number) => string = (n) => `₦${fmt(n)}`): Verdict {
  if (!limits.active) return { ok: false, reason: "You're not on this group's list. Ask the owner to add you." };
  if (limits.openAdvances >= limits.maxOpen)
    return { ok: false, reason: "You still have an advance to retire. Send the receipt for it first, then ask again." };
  if (amount > limits.perRequest) return { ok: false, reason: `That's over your limit of ${money(limits.perRequest)} per request.` };
  if (amount > limits.dailyLeft) return { ok: false, reason: `You have ${money(limits.dailyLeft)} left for today.` };
  if (amount > limits.floatLeft) return { ok: false, reason: `The float has ${money(limits.floatLeft)} left for today.` };
  return { ok: true, needsOwner: amount > approvalOver };
}

export function fmt(n: number): string {
  return n.toLocaleString("en-NG", { maximumFractionDigits: 2 });
}

/** The bytes32 the contract keys the advance by: unique per business and request. */
export function onchainId(businessWallet: string, requestRowId: number, createdAt: number): Hex {
  return keccak256(toHex(`imprest:${businessWallet.toLowerCase()}:${requestRowId}:${createdAt}`));
}

/** Fixes the purpose at payment time: the memo on chain is the hash of what was asked for. */
export function memoHash(staffWallet: string, amount: number, purpose: string, category: string): Hex {
  return keccak256(toHex(JSON.stringify({ staff: staffWallet.toLowerCase(), amount, purpose, category })));
}

/**
 * A Celo transaction hash anywhere in a message: bare ("here is the hash 0x9d2d…") or inside an explorer link
 * (celoscan.io/tx/0x…, explorer.celo.org/…/tx/0x…). Not part of a longer hex string (an address is 40 hex,
 * a signature is longer).
 */
export function txHashIn(text: string): `0x${string}` | null {
  const m = text.match(/(?<![0-9a-fA-F])0x[0-9a-fA-F]{64}(?![0-9a-fA-F])/);
  return m ? (m[0].toLowerCase() as `0x${string}`) : null;
}
