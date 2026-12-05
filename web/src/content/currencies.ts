/** Light on purpose: the staff page imports this without the chain library. */
/** Payout currencies a group member can pick (Textile's Celo corridors). Mirrors agent/src/currencies.ts. */
export const CURRENCIES: Record<string, { name: string; prefix: string; country: string }> = {
  USDT: { name: "USD₮", prefix: "$", country: "Anywhere" },
  cNGN: { name: "cNGN", prefix: "₦", country: "Nigeria" },
  IDRX: { name: "IDRX", prefix: "Rp", country: "Indonesia" },
  wBRL: { name: "wBRL", prefix: "R$", country: "Brazil" },
  wARS: { name: "wARS", prefix: "AR$", country: "Argentina" },
  wMXN: { name: "wMXN", prefix: "MX$", country: "Mexico" },
  wCOP: { name: "wCOP", prefix: "COL$", country: "Colombia" },
};
export const money = (code: string | null | undefined, n: number) => `${(CURRENCIES[code ?? ""] ?? CURRENCIES.cNGN).prefix}${n.toLocaleString("en-US", { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 })}`;
export const usd = (n: number) => money("USDT", n);
/** Everyday amounts in each currency's own units (mirrors agent/src/currencies.ts PRESETS). */
export const PRESETS: Record<string, number[]> = {
  USDT: [5, 10, 20, 50],
  cNGN: [2000, 5000, 10000, 20000],
  IDRX: [50000, 100000, 250000, 500000],
  wBRL: [20, 50, 100, 200],
  wARS: [5000, 10000, 20000, 50000],
  wMXN: [100, 200, 500, 1000],
  wCOP: [20000, 50000, 100000, 200000],
};

