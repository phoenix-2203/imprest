import { checkX402Approvals, normalizeResource, signX402Payment, x402ApprovalError, type Session, type X402Requirement } from "@altananetwork/sdk";

/**
 * Paying an x402 bill with the agent's session key, step by step instead of the SDK's fetchWithX402:
 *  - we choose the option ourselves: USD₮ on Celo is the only token the session may sign for
 *    (AbaPay lists USDC first, and the SDK would pick that and be refused);
 *  - we read the challenge from the PAYMENT-REQUIRED header or the JSON body, and never crash
 *    on a plain-text body;
 *  - we refuse a price above the most the caller allows, before anything is signed.
 */
export type Challenge = { x402Version: number; resource: unknown; accepts: Record<string, any>[] };

export function parseChallenge(header: string | null, text: string): Challenge | null {
  const tries: (() => any)[] = [];
  if (header) tries.push(() => JSON.parse(Buffer.from(header, "base64").toString("utf8")));
  tries.push(() => JSON.parse(text));
  for (const t of tries) {
    try {
      const c = t();
      if (c && Array.isArray(c.accepts) && c.accepts.length) return { x402Version: Number(c.x402Version) || 2, resource: c.resource, accepts: c.accepts };
    } catch {}
  }
  return null;
}

/** The USD₮-on-Celo option as a signable requirement (same shape the SDK builds from a v2 header). */
export function pickRequirement(c: Challenge, url: string, asset: string, maxUnits: bigint): X402Requirement {
  const opt = c.accepts.find(
    (o) => o.scheme === "exact" && o.network === "eip155:42220" && String(o.asset).toLowerCase() === asset.toLowerCase(),
  );
  if (!opt) throw new Error(`x402: no USD₮-on-Celo option offered (saw ${c.accepts.map((o) => `${o.network}/${o.asset}`).join(", ")})`);
  const { maxAmountRequired, x402Version, resource, mimeType, ...rest } = opt;
  const amount = BigInt(String(rest.amount ?? maxAmountRequired));
  if (amount <= 0n || amount > maxUnits) throw new Error(`x402: price ${amount} is above the most allowed (${maxUnits}); nothing was signed`);
  const res = normalizeResource(c.resource, url);
  return { ...rest, amount: amount.toString(), x402Version: c.x402Version, ...(res ? { resource: res } : {}) } as X402Requirement;
}

export async function payX402(session: Session, url: string, asset: string, maxUnits: bigint, f: typeof fetch = fetch) {
  const accept = { accept: "application/json", "X-Agent-Name": "Imprest" };
  const first = await f(url, { headers: accept });
  const firstText = await first.text();
  if (first.status !== 402) return { status: first.status, body: safeJson(firstText), text: firstText };
  const challenge = parseChallenge(first.headers.get("payment-required"), firstText);
  if (!challenge) throw new Error(`x402: the 402 had no readable payment options (content-type ${first.headers.get("content-type")}): ${firstText.slice(0, 160)}`);
  const req = pickRequirement(challenge, url, asset, maxUnits);
  // Same pre-check the SDK makes: refuse before signing if the token isn't an approved signature checker.
  const status = await checkX402Approvals(session, req).catch(() => undefined);
  if (status && !status.ok) throw x402ApprovalError(status, url);
  const { header } = await signX402Payment(session, req);
  const second = await f(url, { headers: { ...accept, "X-PAYMENT": header, "PAYMENT-SIGNATURE": header } });
  const text = await second.text();
  return { status: second.status, body: safeJson(text), text };
}

const safeJson = (t: string) => {
  try {
    return JSON.parse(t);
  } catch {
    return { message: t.slice(0, 300) };
  }
};
