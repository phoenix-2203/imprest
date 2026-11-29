/**
 * Where Imprest pays out today and what's next. The float is always a dollar stablecoin; staff are
 * paid in their local one. Add a corridor here when Textile FX supports it and the agent is wired for it.
 */
export type Corridor = { country: string; currency: string; symbol: string; token: string; live: boolean };

export const CORRIDORS: Corridor[] = [
  { country: "Nigeria", currency: "NGN", symbol: "₦", token: "cNGN", live: true },
];
export const LIVE = CORRIDORS.filter((c) => c.live);
/** The corridor a store pays in (one today). */
export const LOCAL = LIVE[0];
