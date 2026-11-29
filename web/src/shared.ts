import "./style.css";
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

export const units = (n: number) => BigInt(Math.round(n * 1_000_000));
export const fromUnits = (u: bigint) => Number(u) / 1_000_000;
export const naira = (n: number) => `₦${n.toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;
export const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
export const txLink = (h?: string | null, label = "view") => (h ? `<a href="https://celoscan.io/tx/${h}" target=_blank rel=noopener>${label}</a>` : "");
export const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;
export const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export async function api<T = any>(path: string, init: RequestInit & { token?: string } = {}): Promise<T> {
  const headers: Record<string, string> = { ...(init.headers as Record<string, string>) };
  if (init.token) headers["x-owner-token"] = init.token;
  if (init.body && typeof init.body === "string") headers["content-type"] = "application/json";
  const res = await fetch(path, { ...init, headers });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
  return body as T;
}

export function header(active: string) {
  const el = document.createElement("header");
  el.className = "top";
  el.innerHTML = `<a class=brand href="/">Imprest<span>.</span></a><nav>${[
    ["/owner.html", "For owners"],
    ["/proof.html", "Proof"],
  ]
    .map(([h, l]) => `<a href="${h}" ${active === h ? 'style="color:var(--ink)"' : ""}>${l}</a>`)
    .join("")}</nav>`;
  document.body.prepend(el);
}
