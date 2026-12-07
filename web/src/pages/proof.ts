import "../style.css";
import "../styles/proof.css";
import { chrome } from "../ui/chrome";
import { AMOUNT_RE, amountIn, bindCopy, esc, short, sumsByCurrency, txA, addrA } from "../ui/money";
import { getProof, identityHtml, tractionHtml, caseStudyHtml, groupsHtml, type Proof, type ProofTx } from "../ui/traction";

chrome("/proof.html");
const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector(s) as T;

const KIND: Record<string, { label: string; proves: string }> = {
  convert: { label: "Conversion", proves: "USD₮ from the float swapped for a local stablecoin on Textile FX at a firm quote, in one transaction. On group floats the swap happens inside the payout itself." },
  swapback: { label: "Swap back", proves: "Money a member returned, in a local stablecoin, swapped back to USD₮ on Textile FX at a firm quote (the sell side of the same service), so the float stays in dollars." },
  disburse: { label: "Payout", proves: "A registered member paid in their own stablecoin through the group's rules contract, inside their per-request, daily and group caps." },
  retire: { label: "Retirement", proves: "An advance closed against a receipt: the receipt's hash and the amount it supports are written on Celo." },
  revoke: { label: "Revoke", proves: "The owner switched the agent off: its session key was removed from the group wallet in one transaction, so it can't pay anything." },
  bill: { label: "Bill", proves: "A bill, such as airtime or prepaid electricity, paid straight to the biller over x402 from the float. The biller's confirmation is the receipt." },
};

/** ERC-8021 tag check: does the transaction's input carry our code? Cached per hash for the session. */
const TAG_HEX = Array.from(new TextEncoder().encode("imprest"), (b) => b.toString(16).padStart(2, "0")).join("");
async function tagged(hash: string): Promise<boolean | null> {
  const key = `imprest.tag.${hash}`;
  try {
    const hit = sessionStorage.getItem(key);
    if (hit) return hit === "1";
  } catch {}
  try {
    const r = await fetch("https://forno.celo.org", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getTransactionByHash", params: [hash] }),
    }).then((x) => x.json());
    const ok = String(r?.result?.input ?? "").toLowerCase().includes(TAG_HEX);
    try {
      sessionStorage.setItem(key, ok ? "1" : "0");
    } catch {}
    return ok;
  } catch {
    return null;
  }
}

const amountOf = (t: ProofTx) => {
  if (t.kind === "convert" || t.kind === "swapback") return t.detail?.replace("->", "→").replace("USDT", "USD₮") ?? "";
  const a = amountIn(t.detail);
  return a ? `${a.prefix}${a.n.toLocaleString("en-US", { minimumFractionDigits: Number.isInteger(a.n) ? 0 : 2, maximumFractionDigits: 2 })}` : "";
};
const what = (t: ProofTx) => {
  if (t.kind === "disburse") return (t.detail ?? "").replace(AMOUNT_RE, "").trim();
  if (t.kind === "retire" && /returned in full/.test(t.detail ?? "")) return "advance not needed: returned in full to the group";
  if (t.kind === "retire" && /accepted by the owner/.test(t.detail ?? "")) return `receipt checked by the owner: ${t.detail}`;
  if (t.kind === "retire") return `proof for ${(t.detail ?? "").replace(AMOUNT_RE, "").replace(/^\s*of\s*/, "an advance of ")}`;
  if (t.kind === "convert") return "float top-up for a payout";
  if (t.kind === "swapback") return "returned money swapped back to USD₮ on Textile FX";
  if (t.kind === "revoke") return "agent key revoked by the owner";
  return t.detail ?? "";
};

function render(p: Proof) {
  const months = [...new Set(p.transactions.map((t) => new Date(t.created_at * 1000).toISOString().slice(0, 7)))];
  $("#top").innerHTML = tractionHtml(p);
  $("#ids").innerHTML = identityHtml(p) + caseStudyHtml(p) + groupsHtml(p);
  bindCopy($("#ids"));
  $("#fMonth").innerHTML = `<option value="">All months</option>${months.map((m) => `<option>${m}</option>`).join("")}`;

  const draw = () => {
    const type = $<HTMLSelectElement>("#fType").value;
    const who = $<HTMLSelectElement>("#fWho").value;
    const month = $<HTMLSelectElement>("#fMonth").value;
    const rows = p.transactions.filter(
      (t) =>
        (!type || t.kind === type) &&
        (!who || (who === "team" ? !!t.team : !t.team)) &&
        (!month || new Date(t.created_at * 1000).toISOString().startsWith(month)),
    );
    const paid = sumsByCurrency(rows.filter((t) => t.kind === "disburse").map((t) => t.detail));
    $("#count").textContent = `${rows.length} transaction${rows.length === 1 ? "" : "s"}`;
    $("#rows").innerHTML =
      rows
        .map(
          (t) => `<tr>
          <td data-l="When">${new Date(t.created_at * 1000).toLocaleString("en-NG", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })}</td>
          <td data-l="Type"><b>${KIND[t.kind]?.label ?? esc(t.kind)}</b>${t.team ? ' <span class="imp-tag">test</span>' : ' <span class="imp-tag imp-tag--ok">real user</span>'}</td>
          <td data-l="Group">${esc(t.business ?? "")}</td>
          <td data-l="What">${esc(what(t))}${t.counterparty ? `<br><span class="imp-small imp-muted">to ${addrA(t.counterparty)}</span>` : ""}</td>
          <td class="imp-r" data-l="Amount">${esc(amountOf(t))}</td>
          <td data-l="x402">${t.verified === 1 ? '<span class="imp-tag imp-tag--ok" title="Confirmed independently via Chainstack on buy, paid over x402">✓ x402</span>' : t.verified === 0 ? '<span class="imp-tag imp-tag--warn">not confirmed</span>' : '<span class="imp-muted">–</span>'}</td>
          <td data-l="Tag" data-tag="${esc(t.hash)}"><span class="imp-muted">…</span></td>
          <td data-l="Celo">${txA(t.hash, undefined, t.kind === "retire" || t.kind === "revoke")}</td>
        </tr>`,
        )
        .join("") || `<tr><td colspan="8" class="imp-ledger__empty">No transactions match these filters.</td></tr>`;
    $("#foot").innerHTML = rows.length
      ? `<tr><td colspan="4">${rows.length} shown · paid to people</td><td class="imp-r">${esc(paid)}</td><td colspan="3"></td></tr>`
      : "";
    checkTags();
  };
  for (const id of ["#fType", "#fWho", "#fMonth"]) $(id).addEventListener("change", draw);
  draw();
  // Owner decisions with no transaction of their own: shown too, so every settlement is visible.
  const dec = (p as any).decisions as { created_at: number; business: string; team: boolean; what: string }[] | undefined;
  const box = document.querySelector<HTMLElement>("#decisions");
  if (box)
    box.innerHTML = dec?.length
      ? `<ul class="imp-pf-decisions">${dec
          .map((x) => `<li><span class="imp-small imp-muted">${new Date(x.created_at * 1000).toLocaleString("en-NG", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span> <b>${esc(x.business)}</b>${x.team ? ' <span class="imp-tag">test</span>' : ' <span class="imp-tag imp-tag--ok">real user</span>'}: ${esc(x.what)}</li>`)
          .join("")}</ul>`
      : `<p class="imp-small imp-muted">None yet. When an owner rejects a receipt or forgives change, it's listed here.</p>`;
}

/** Checks the tag on each visible row, four at a time. */
function checkTags() {
  const cells = [...document.querySelectorAll<HTMLElement>("[data-tag]")].slice(0, 60);
  let i = 0;
  const next = async (): Promise<void> => {
    const cell = cells[i++];
    if (!cell) return;
    const ok = await tagged(cell.dataset.tag!);
    cell.innerHTML = ok === null ? '<span class="imp-muted" title="Couldn\'t reach a Celo node">?</span>' : ok ? '<span class="imp-tag imp-tag--ok" title="The attribution tag is in this transaction\'s input">tag ✓</span>' : '<span class="imp-tag imp-tag--warn">no tag</span>';
    return next();
  };
  void Promise.all([next(), next(), next(), next()]);
}

$("#explain").innerHTML = Object.values(KIND)
  .map((k) => `<div><dt>${k.label}</dt><dd>${k.proves}</dd></div>`)
  .join("") + `<div><dt>✓ x402</dt><dd>After each payout and retirement the agent paid $0.01 (USD₮) over x402 to Chainstack on buy to confirm the transaction independently.</dd></div><div><dt>tag ✓</dt><dd>Your browser fetched the transaction from a public Celo node and found the attribution code <code>imprest</code> in its input (ERC-8021).</dd></div>`;
$("#contracts").innerHTML = `Group factory ${addrA("0xa369d07abcbe52f7f4a0749f16ce6c68d16c43ea")} · v1 factory ${addrA("0x7e8DEA3FF18Cb2c267Fca6f0814DC2c55F1A25FC")} · Textile reactor ${addrA("0xa9AA0a64769cBed4d3B1Ceb4Df01CdE915C235b3")} · cNGN ${addrA("0xF6829D7393dAe24509eb1E52eE8e572e2E271a4f")} · USD₮ ${addrA("0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e")}`;

getProof()
  .then(render)
  .catch((e) => {
    $("#rows").innerHTML = `<tr><td colspan="8" class="imp-ledger__empty">The ledger didn't load (${esc(e.message)}). Refresh to try again.</td></tr>`;
  });
void short;
