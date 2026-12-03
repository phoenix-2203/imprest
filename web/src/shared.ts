import "./style.css";
import { chrome } from "./ui/chrome";
import { createPublicClient, http, parseAbi, type Address } from "viem";
import { celo } from "viem/chains";

export const TOKENS = {
  USDT: "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e" as Address,
  cNGN: "0xF6829D7393dAe24509eb1E52eE8e572e2E271a4f" as Address,
};
export const TEXTILE_REACTOR = "0xa9AA0a64769cBed4d3B1Ceb4Df01CdE915C235b3" as Address;
export const ATTRIBUTION = ["imprest", "celo_9bf0687adf2f"];

export const pub = createPublicClient({ chain: celo, transport: http("https://forno.celo.org") });
export const erc20 = parseAbi(["function balanceOf(address) view returns (uint256)", "function allowance(address,address) view returns (uint256)", "function approve(address,uint256) returns (bool)", "function transfer(address,uint256) returns (bool)"]);
export const factoryAbi = parseAbi(["function create(uint128) returns (address)", "function policyOf(address) view returns (address)"]);
export const policyAbi = parseAbi([
  "function setStaff(address who, uint128 perRequestCap, uint128 dailyCap, uint32 maxOpen)",
  "function removeStaff(address who)",
  "function setFloatDailyCap(uint128 cap)",
  "function floatDailyCap() view returns (uint128)",
]);

export const teamFactoryAbi = parseAbi(["function create(uint128) returns (address)", "function teamOf(address) view returns (address)"]);
export const teamAbi = parseAbi([
  "function setMember(address who, uint128 perRequestCap, uint128 dailyCap, uint32 maxOpen)",
  "function removeMember(address who)",
  "function setTeamDailyCap(uint128 cap)",
  "function teamDailyCap() view returns (uint128)",
]);

/** Payout currencies a team member can pick (Textile's Celo corridors). Mirrors agent/src/currencies.ts. */
export const CURRENCIES: Record<string, { name: string; prefix: string; country: string }> = {
  USDT: { name: "USD₮", prefix: "$", country: "Anywhere" },
  cNGN: { name: "cNGN", prefix: "₦", country: "Nigeria" },
  IDRX: { name: "IDRX", prefix: "Rp", country: "Indonesia" },
  wBRL: { name: "wBRL", prefix: "R$", country: "Brazil" },
  wARS: { name: "wARS", prefix: "AR$", country: "Argentina" },
  wMXN: { name: "wMXN", prefix: "MX$", country: "Mexico" },
  wCOP: { name: "wCOP", prefix: "COL$", country: "Colombia" },
};
export const money = (code: string | null | undefined, n: number) => `${(CURRENCIES[code ?? ""] ?? CURRENCIES.cNGN).prefix}${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
export const usd = (n: number) => money("USDT", n);

export const units = (n: number) => BigInt(Math.round(n * 1_000_000));
export const fromUnits = (u: bigint) => Number(u) / 1_000_000;
export const naira = (n: number) => `₦${n.toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;
export const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
export const txLink = (h?: string | null, label = "view") => (h ? `<a href="https://celoscan.io/tx/${h}" target=_blank rel=noopener>${label}</a>` : "");
export const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;
export const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export { api } from "./api";

/** Old pages call header(); it now mounts the new site chrome. */
export function header(active: string) {
  chrome(active);
}
