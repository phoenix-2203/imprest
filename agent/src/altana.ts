import { mkdirSync, readFileSync, writeFileSync, existsSync, chmodSync } from "node:fs";
import path from "node:path";
import {
  CELO,
  createClient,
  createPrivateKeySigner,
  deserializeSession,
  signerFromPrivateKey,
  type Session,
} from "@altananetwork/sdk";
import type { Address, Hex } from "viem";
import { config } from "./config.js";
import { TOKENS } from "./chain.js";
import type { Call } from "./textile.js";

export const altana = createClient({
  chains: [CELO],
  appCode: config.attributionCodes, // ERC-8021: "altana,imprest,celo_..." on every transaction
  agentIdentity: {
    name: "Imprest",
    description: "Petty cash agent: pays staff in cNGN within limits the owner set, retires every advance against a receipt.",
    endpoint: config.publicUrl,
  },
});

/**
 * One session key per business, generated here and never sent anywhere.
 * The owner's browser only ever sees its public key, grants it, and sends back the
 * serialized session (which carries no secret).
 */
function keyFile(wallet: string) {
  return path.join(config.secretsDir, `${wallet.toLowerCase()}.key`);
}

export function sessionPublicKey(wallet: string): { address: Address; publicKey: Hex } {
  mkdirSync(config.secretsDir, { recursive: true, mode: 0o700 });
  const file = keyFile(wallet);
  if (!existsSync(file)) {
    const fresh = createPrivateKeySigner();
    writeFileSync(file, fresh._privateKey, { mode: 0o600 });
    chmodSync(file, 0o600);
  }
  const signer = signerFromPrivateKey(readFileSync(file, "utf8").trim() as Hex);
  return { address: signer.address, publicKey: signer.publicKey };
}

export function loadSession(wallet: string, sessionJson: string): Session {
  const signer = signerFromPrivateKey(readFileSync(keyFile(wallet), "utf8").trim() as Hex);
  return deserializeSession(JSON.parse(sessionJson), signer);
}

export class ExecuteError extends Error {
  constructor(message: string, readonly statusCode?: number) {
    super(message);
  }
}

/** Runs calls from the business's float as the agent. Fees come out of the USD₮ cap. */
export async function runAsAgent(session: Session, calls: Call[]): Promise<Hex> {
  const result = await altana.execute({ session, calls, feeToken: TOKENS.USDT });
  if (result.status !== "CONFIRMED" || !result.transactionHash) {
    throw new ExecuteError(`Altana execute ${result.status} (code ${result.statusCode ?? "?"})`, result.statusCode);
  }
  return result.transactionHash;
}

/**
 * Pays an x402 bill from the float with the agent's session key. AbaPay's 402 offers USD₮ on Celo over
 * EIP-3009; Celo's USD₮ checks smart-wallet signatures (ERC-1271), so the store pays from the float it already holds.
 * The SDK refuses before signing if the session's USD₮ cap or its signature-checker approval would stop it.
 */
export async function payX402(session: Session, url: string): Promise<{ status: number; body: any }> {
  const res = await altana.fetchWithX402({ session, url, preferRail: "eip3009" });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
