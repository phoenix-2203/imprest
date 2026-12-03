import { createPublicClient, http, parseAbi, type Address } from "viem";
import { celo } from "viem/chains";
import { config } from "./config.js";

export const TOKENS = {
  USDT: "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e" as Address, // 6 decimals (checked on chain)
  cNGN: "0xF6829D7393dAe24509eb1E52eE8e572e2E271a4f" as Address, // 6 decimals (checked on chain)
} as const;

export const DECIMALS = 6;
export const TEXTILE_REACTOR = "0xa9AA0a64769cBed4d3B1Ceb4Df01CdE915C235b3" as Address;

export const erc20Abi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function transfer(address to, uint256 amount) returns (bool)",
]);

export const policyAbi = parseAbi([
  "function float() view returns (address)",
  "function token() view returns (address)",
  "function floatDailyCap() view returns (uint128)",
  "function staff(address) view returns (bool active, uint32 openAdvances, uint32 maxOpen, uint64 day, uint128 perRequestCap, uint128 dailyCap, uint128 spentToday)",
  "function advances(bytes32) view returns (address staff, uint64 issuedAt, uint64 retiredAt, uint128 amount, uint128 spent, bytes32 memo, bytes32 receipt)",
  "function remainingToday(address) view returns (uint128 staffLeft, uint128 floatLeft)",
  "function setStaff(address who, uint128 perRequestCap, uint128 dailyCap, uint32 maxOpen)",
  "function removeStaff(address who)",
  "function setFloatDailyCap(uint128 cap)",
  "function disburse(bytes32 id, address to, uint128 amount, bytes32 memo)",
  "function retire(bytes32 id, uint128 spent, bytes32 receipt)",
  "event Disbursed(bytes32 indexed id, address indexed staff, uint128 amount, bytes32 memo)",
  "event Retired(bytes32 indexed id, address indexed staff, uint128 spent, uint128 change, bytes32 receipt)",
]);

export const teamAbi = parseAbi([
  "function float() view returns (address)",
  "function teamDailyCap() view returns (uint128)",
  "function members(address) view returns (bool active, uint32 open, uint32 maxOpen, uint64 day, uint128 perRequestCap, uint128 dailyCap, uint128 spentToday)",
  "function remainingToday(address) view returns (uint128 memberLeft, uint128 teamLeft)",
  "function payable_(address) view returns (bool)",
  "function setMember(address who, uint128 perRequestCap, uint128 dailyCap, uint32 maxOpen)",
  "function removeMember(address who)",
  "function setTeamDailyCap(uint128 cap)",
  "function setCurrency(address token, bool allowed)",
  "function mark(address token)",
  "function advance(bytes32 id, address to, address token, uint128 amount, uint128 maxUsd, bytes32 memo)",
  "function retire(bytes32 id, uint128 spent, bytes32 proof)",
]);

export const teamFactoryAbi = parseAbi([
  "function create(uint128 teamDailyCap) returns (address)",
  "function teamOf(address) view returns (address)",
]);

export const factoryAbi = parseAbi([
  "function create(uint128 floatDailyCap) returns (address)",
  "function policyOf(address) view returns (address)",
]);

export const publicClient = createPublicClient({ chain: celo, transport: http(config.rpcUrl) });

/** Naira (whole units, may have kobo) to 6-decimal token units. */
export function toUnits(naira: number): bigint {
  return BigInt(Math.round(naira * 1_000_000));
}

export function fromUnits(units: bigint): number {
  return Number(units) / 1_000_000;
}
