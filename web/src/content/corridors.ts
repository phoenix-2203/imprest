/**
 * Where Imprest pays out today and what's next. The float is always a dollar stablecoin; members are
 * paid in the one they pick. Add a corridor here when Textile FX supports it and the agent is wired for it.
 */
export type Corridor = { country: string; currency: string; symbol: string; token: string; live: boolean };

export const CORRIDORS: Corridor[] = [
  { country: "Nigeria", currency: "NGN", symbol: "₦", token: "cNGN", live: true },
  { country: "Brazil", currency: "BRL", symbol: "R$", token: "wBRL", live: true },
  { country: "Indonesia", currency: "IDR", symbol: "Rp", token: "IDRX", live: true },
  { country: "Mexico", currency: "MXN", symbol: "MX$", token: "wMXN", live: true },
  { country: "Argentina", currency: "ARS", symbol: "AR$", token: "wARS", live: true },
  { country: "Colombia", currency: "COP", symbol: "COL$", token: "wCOP", live: true },
];
export const LIVE = CORRIDORS.filter((c) => c.live);
/** The corridor a store pays in (one today). */
export const LOCAL = LIVE[0];
