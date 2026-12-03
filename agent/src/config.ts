import { existsSync } from "node:fs";
import path from "node:path";
import type { Address } from "viem";

// Load the repo's .env ourselves (works the same under tsx, node and watch mode).
const envFile = process.env.ENV_FILE ?? path.resolve(import.meta.dirname, "../../.env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

function req(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing ${name} in .env (see .env.example)`);
  return v;
}

function opt(name: string, fallback = ""): string {
  return process.env[name] || fallback; // empty in .env means "use the default"
}

/** Everything the agent reads from the environment, read once. Secrets never leave this process. */
export const config = {
  rpcUrl: opt("CELO_RPC_URL", "https://forno.celo.org"),
  chainId: 42220,
  /** Bills through AbaPay are hidden unless BILLS=on (AbaPay's service was paused, Dec 2026). */
  bills: process.env.BILLS === "on",
  attributionCodes: opt("ATTRIBUTION_CODES", "imprest,celo_9bf0687adf2f")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
  textileApiKey: () => req("TEXTILE_API_KEY"),
  telegramToken: () => req("TELEGRAM_BOT_TOKEN"),
  factory: () => req("FACTORY_ADDRESS") as Address,
  /** v2 (any-currency teams), deployed 3 Dec 2026. New stores use it; v1 stores keep working. */
  teamFactory: opt("TEAM_FACTORY_ADDRESS", "0xa369d07abcbe52f7f4a0749f16ce6c68d16c43ea") as Address,
  publicUrl: opt("PUBLIC_URL", "http://localhost:8787"),
  port: Number(opt("PORT", "8787")),
  dataDir: opt("DATA_DIR", "./data"),
  secretsDir: opt("SECRETS_DIR", "./secrets"),
  /** Keep this many naira of cNGN ready in the float before converting more from USD₮. */
  minCngnBuffer: Number(opt("MIN_CNGN_BUFFER", "20000")),
  /** Business wallets that are our own tests (comma separated); shown as "team" on the proof page. */
  teamWallets: opt("TEAM_WALLETS").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean),
};
