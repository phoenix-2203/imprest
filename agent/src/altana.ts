import { mkdirSync, readFileSync, writeFileSync, existsSync, chmodSync, renameSync } from "node:fs";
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
    description: "Group spending agent: pays each group member in their own stablecoin from a USD₮ float, within limits the owner set on chain, and closes every advance against proof of the spend.",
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

/**
 * A fresh agent key for this wallet. Altana's KeyStore never re-registers a key once it has been
 * revoked, so switching the agent on again after a revoke needs a new one. The old file is kept, renamed.
 */
export function rotateSessionKey(wallet: string): { address: Address; publicKey: Hex } {
  const file = keyFile(wallet);
  if (existsSync(file)) renameSync(file, `${file}.retired-${Date.now()}`);
  return sessionPublicKey(wallet);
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
