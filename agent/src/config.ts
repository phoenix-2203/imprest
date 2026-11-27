import type { Address } from "viem";

function req(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing ${name} in .env (see .env.example)`);
  return v;
}

function opt(name: string, fallback = ""): string {
  return process.env[name] ?? fallback;
}

/** Everything the agent reads from the environment, read once. Secrets never leave this process. */
export const config = {
  rpcUrl: opt("CELO_RPC_URL", "https://forno.celo.org"),
  chainId: 42220,
  attributionCodes: opt("ATTRIBUTION_CODES", "imprest,celo_9bf0687adf2f")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
  textileApiKey: () => req("TEXTILE_API_KEY"),
  telegramToken: () => req("TELEGRAM_BOT_TOKEN"),
  factory: () => req("FACTORY_ADDRESS") as Address,
  publicUrl: opt("PUBLIC_URL", "http://localhost:8787"),
  port: Number(opt("PORT", "8787")),
  dataDir: opt("DATA_DIR", "./data"),
  secretsDir: opt("SECRETS_DIR", "./secrets"),
  /** Keep this many naira of cNGN ready in the float before converting more from USD₮. */
  minCngnBuffer: Number(opt("MIN_CNGN_BUFFER", "20000")),
};
