import type { Address } from "viem";

/**
 * What a group member can be paid in (v2). The float is always USD₮; Textile FX swaps into the
 * rest on Celo (addresses from Textile's address book). Amounts in the app are in whole units of
 * the member's currency; `units` converts to the token's own decimals.
 */
export type Currency = { code: string; name: string; prefix: string; address: Address; decimals: number; country: string };

export const CURRENCIES: Record<string, Currency> = {
  USDT: { code: "USDT", name: "USD₮", prefix: "$", address: "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e", decimals: 6, country: "Anywhere" },
  cNGN: { code: "cNGN", name: "cNGN", prefix: "₦", address: "0xF6829D7393dAe24509eb1E52eE8e572e2E271a4f", decimals: 6, country: "Nigeria" },
  IDRX: { code: "IDRX", name: "IDRX", prefix: "Rp", address: "0x18Bc5bcC660cf2B9cE3cd51a404aFe1a0cBD3C22", decimals: 2, country: "Indonesia" },
  wBRL: { code: "wBRL", name: "wBRL", prefix: "R$", address: "0xD76f5Faf6888e24D9F04Bf92a0c8B921FE4390e0", decimals: 18, country: "Brazil" },
  wARS: { code: "wARS", name: "wARS", prefix: "AR$", address: "0x0DC4F92879B7670e5f4e4e6e3c801D229129D90D", decimals: 18, country: "Argentina" },
  wMXN: { code: "wMXN", name: "wMXN", prefix: "MX$", address: "0x337E7456B420bD3481e7FA61fA9850343d610d34", decimals: 18, country: "Mexico" },
  wCOP: { code: "wCOP", name: "wCOP", prefix: "COL$", address: "0x8a1D45e102e886510e891d2Ec656a708991e2D76", decimals: 18, country: "Colombia" },
};

export const currency = (code: string | null | undefined): Currency => CURRENCIES[code ?? ""] ?? CURRENCIES.cNGN;

/** Whole units (may have decimals) to the token's base units, without floating-point drift. */
export function units(code: string, amount: number): bigint {
  const c = currency(code);
  const [i, f = ""] = amount.toFixed(Math.min(c.decimals, 6)).split(".");
  return BigInt(i) * 10n ** BigInt(c.decimals) + BigInt((f + "0".repeat(c.decimals)).slice(0, c.decimals) || "0");
}

export function fromBase(code: string, base: bigint): number {
  const c = currency(code);
  return Number(base) / 10 ** c.decimals;
}

/** "$40", "₦8,000", "Rp150,000", "R$ 120.50". */
export function money(code: string, amount: number): string {
  const c = currency(code);
  return `${c.prefix}${amount.toLocaleString("en-US", { minimumFractionDigits: Number.isInteger(amount) ? 0 : 2, maximumFractionDigits: 2 })}`;
}

/**
 * A currency named in a typed request: "$20 claude", "20 usdt claude", "R$50 lunch", "₦5000 data".
 * Longer signs are checked first so "R$"/"MX$" aren't read as "$". Plain "pesos" is ambiguous: no match.
 */
export function detectCurrency(text: string): string | null {
  const t = text.toLowerCase();
  const signs: [RegExp, string][] = [
    [/col\$|\bwcop\b|\bcop\b|colombian/, "wCOP"],
    [/ar\$|\bwars\b|\bars\b|argentin/, "wARS"],
    [/mx\$|\bwmxn\b|\bmxn\b|mexican/, "wMXN"],
    [/r\$|\bwbrl\b|\bbrl\b|\breais\b|\breal\b/, "wBRL"],
    [/\brp\s?\d|\bidrx?\b|\brupiah\b/, "IDRX"],
    [/₦|\bc?ngn\b|\bnaira\b/, "cNGN"],
    [/us\$|\$|\busd[t₮]?\b|\bdollars?\b/, "USDT"],
  ];
  for (const [re, code] of signs) if (re.test(t)) return code;
  return null;
}

/** A request's own currency: v2 rows carry one; rows from before (v1 stores) are naira. */
export const reqCur = (r: { currency?: string | null }) => r.currency ?? "cNGN";
export const reqMoney = (r: { currency?: string | null }, n: number) => money(reqCur(r), n);
/** A store's limits and approval amount: dollars on v2 teams, naira on v1 stores. */
export const limitMoney = (b: { version?: number }, n: number) => money(b.version === 2 ? "USDT" : "cNGN", n);
/** What a member is paid in. */
export const memberCur = (b: { version?: number }, s: { currency?: string | null }) => (b.version === 2 ? (s.currency ?? "USDT") : "cNGN");

/** Quick amounts for the chat menu, in each currency's own units. */
export const PRESETS: Record<string, number[]> = {
  USDT: [5, 10, 20, 50],
  cNGN: [2000, 5000, 10000, 20000],
  IDRX: [50000, 100000, 250000, 500000],
  wBRL: [20, 50, 100, 200],
  wARS: [5000, 10000, 20000, 50000],
  wMXN: [100, 200, 500, 1000],
  wCOP: [20000, 50000, 100000, 200000],
};
