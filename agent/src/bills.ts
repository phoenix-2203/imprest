/**
 * Bills paid straight to the biller through AbaPay (x402 on Celo): airtime and prepaid electricity.
 * No cash changes hands and no receipt can be faked: AbaPay's confirmation is the receipt.
 */
export type Bill =
  | { kind: "airtime"; serviceID: string; amount: number; phone: string }
  | { kind: "electricity"; serviceID: string; amount: number; meter: string; phone?: string };

const NETWORKS: Record<string, string> = { mtn: "mtn", airtel: "airtel", glo: "glo", "9mobile": "etisalat", etisalat: "etisalat" };
const DISCOS: Record<string, string> = {
  ikeja: "ikeja-electric", ikedc: "ikeja-electric", eko: "eko-electric", ekedc: "eko-electric",
  ibadan: "ibadan-electric", ibedc: "ibadan-electric", abuja: "abuja-electric", aedc: "abuja-electric",
  kano: "kano-electric", kedco: "kano-electric", portharcourt: "portharcourt-electric", phed: "portharcourt-electric",
  jos: "jos-electric", jed: "jos-electric", kaduna: "kaduna-electric", enugu: "enugu-electric", eedc: "enugu-electric",
  benin: "benin-electric", bedc: "benin-electric", aba: "aba-electric", yola: "yola-electric",
};

const phoneIn = (t: string) => t.replace(/\s|-/g, "").match(/(?:\+?234|0)[789][01]\d{8}/)?.[0]?.replace(/^\+?234/, "0") ?? null;
const amountIn = (t: string) => {
  const m = t.replace(/[₦,]/g, "").match(/\b(\d+(?:\.\d+)?)\s*(k)?\b/i);
  return m ? Number(m[1]) * (m[2] ? 1000 : 1) : null;
};

/** "airtime 1000 mtn 08031234567", "light 5000 ibadan meter 45012345678", "nepa token 3k ikeja 4501…". */
export function parseBill(text: string): Bill | { error: string } | null {
  const t = text.toLowerCase();
  if (/\b(airtime|recharge|credit|top ?up)\b/.test(t)) {
    const phone = phoneIn(text);
    const net = Object.keys(NETWORKS).find((n) => new RegExp(`\\b${n}\\b`).test(t));
    // Drop the phone number however it was spaced ("0803 123 4567", "+234 803…") before reading the amount.
    const withoutPhone = text.replace(/(?:\+?234|0)[\s-]*[789][01](?:[\s-]*\d){8}/, " ");
    const amount = amountIn(withoutPhone);
    if (!amount) return { error: 'Say how much, e.g. "airtime 1000 mtn 08031234567".' };
    if (!phone) return { error: "Add the phone number, e.g. 08031234567." };
    if (!net) return { error: "Which network? mtn, airtel, glo or 9mobile." };
    return { kind: "airtime", serviceID: NETWORKS[net], amount, phone };
  }
  if (/\b(light|electricity|nepa|power|meter|units)\b/.test(t)) {
    const meter = text.replace(/[\s-]/g, " ").match(/\b\d{11,13}\b/)?.[0] ?? null;
    const disco = Object.keys(DISCOS).find((d) => new RegExp(`\\b${d}\\b`).test(t));
    const amount = amountIn(meter ? text.replace(meter, " ") : text);
    if (!amount) return { error: 'Say how much, e.g. "light 5000 ibadan meter 45012345678".' };
    if (!meter) return { error: "Add the meter number (11–13 digits)." };
    if (!disco) return { error: "Which DisCo? e.g. ikeja, eko, ibadan, abuja, kano, portharcourt, enugu, benin." };
    return { kind: "electricity", serviceID: DISCOS[disco], amount, meter };
  }
  return null;
}

export function billUrl(b: Bill): string {
  const q = new URLSearchParams({ serviceID: b.serviceID, amount: String(b.amount) });
  if (b.kind === "airtime") {
    q.set("serviceCategory", "AIRTIME");
    q.set("phone", b.phone);
  } else {
    q.set("serviceCategory", "ELECTRICITY");
    q.set("billersCode", b.meter);
    q.set("variation_code", "prepaid");
    if (b.phone) q.set("phone", b.phone);
  }
  return `https://agents.abapays.com/api/pay/x402?${q}`;
}

export function describeBill(b: Bill): string {
  return b.kind === "airtime"
    ? `₦${b.amount.toLocaleString("en-NG")} ${b.serviceID === "etisalat" ? "9mobile" : b.serviceID.toUpperCase()} airtime to ${b.phone}`
    : `₦${b.amount.toLocaleString("en-NG")} electricity (${b.serviceID.replace("-electric", "")}) for meter ${b.meter}`;
}

/** The USDC price AbaPay quotes for this bill (from its 402), in 6-decimal units. Nothing is paid. */
export async function quoteBill(b: Bill, f: typeof fetch = fetch): Promise<bigint> {
  const res = await f(billUrl(b));
  const body = (await res.json().catch(() => ({}))) as any;
  if (res.status !== 402) throw new Error(`AbaPay quote failed (${res.status}): ${body?.error ?? body?.message ?? ""}`);
  const usdc = (body.accepts ?? []).find((a: any) => String(a.asset).toLowerCase() === "0xceba9300f2b948710d2653dd7b07f33a8b32118c");
  if (!usdc) throw new Error("AbaPay didn't offer USDC on Celo for this bill");
  return BigInt(usdc.amount ?? usdc.maxAmountRequired);
}

export type BillReceipt = { ok: boolean; status: string; message: string; requestId: string | null; txHash: string | null; token: string | null; raw: unknown };

export function parseBillReceipt(body: any): BillReceipt {
  const token = body?.token ?? body?.purchased_code ?? body?.meter_token ?? body?.data?.token ?? null;
  return {
    ok: body?.success === true || /success/i.test(String(body?.status ?? "")),
    status: String(body?.status ?? ""),
    message: String(body?.message ?? ""),
    requestId: body?.request_id ?? null,
    txHash: body?.tx_hash ?? null,
    token: token ? String(token) : null,
    raw: body,
  };
}
