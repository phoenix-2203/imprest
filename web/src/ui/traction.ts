import { api } from "../api";
import { FACTS, agentPage } from "../content/facts";
import { CASE_STUDIES, type CaseStudy } from "../content/case-study";
import { addrA, amountIn, copyBtn, esc, short, sumsByCurrency, txA, day } from "./money";
import { icon } from "./icons";

export type ProofTx = { hash: string; kind: string; detail: string | null; counterparty: string | null; team: number; verified: number | null; created_at: number; business: string | null };
export type ProofStore = { name: string; wallet: string; agentId: string | null; live: boolean; team: boolean; since: number };
export type Proof = { businesses: number; staffPaid: number; paidChecks: number; transactions: ProofTx[]; stores?: ProofStore[]; attribution?: string | null };

export type Tally = { tx: number; payouts: number; paid: string; staff: number; conversions: number; retirements: number; bills: number; x402: number; stores: number };

let cached: Promise<Proof> | null = null;
export const getProof = () => (cached ??= api<Proof>("/api/proof"));


/** Counts real users and our own tests separately. Never merged. */
export function tally(p: Proof): { real: Tally; team: Tally } {
  const make = (team: boolean): Tally => {
    const rows = p.transactions.filter((t) => !!t.team === team);
    const payouts = rows.filter((t) => t.kind === "disburse");
    return {
      tx: rows.length,
      payouts: payouts.length,
      paid: sumsByCurrency(payouts.map((t) => t.detail)),
      staff: new Set(payouts.map((t) => t.counterparty?.toLowerCase()).filter(Boolean)).size,
      // v1 logged swaps separately; v2 swaps happen inside a payout in any currency but dollars.
      conversions: rows.filter((t) => t.kind === "convert" || t.kind === "swapback").length + payouts.filter((t) => { const a = amountIn(t.detail); return !!a && a.prefix !== "$" && !rows.some((c) => c.kind === "convert" && c.hash === t.hash); }).length,
      retirements: rows.filter((t) => t.kind === "retire").length,
      bills: rows.filter((t) => t.kind === "bill").length,
      x402: rows.filter((t) => t.verified === 1).length,
      stores: (p.stores ?? []).filter((s) => s.team === team && s.live).length,
    };
  };
  return { real: make(false), team: make(true) };
}

const kpi = (label: string, value: string, sub?: string) =>
  `<div class="imp-kpi"><dt>${label}</dt><dd>${value}${sub ? `<small>${sub}</small>` : ""}</dd></div>`;

/** The traction strip: real users first, our own tests on their own line. */
export function tractionHtml(p: Proof) {
  const { real, team } = tally(p);
  const row = (t: Tally, who: string) => `
    <dl class="imp-kpis" aria-label="${who}">
      ${kpi("Tagged transactions on Celo", String(t.tx))}
      ${kpi("Paid to people", esc(t.paid), `${t.payouts} payout${t.payouts === 1 ? "" : "s"} · ${t.staff} ${t.staff === 1 ? "person" : "people"}`)}
      ${kpi("Textile FX conversions", String(t.conversions), "USD₮ ⇄ local stablecoins, both ways")}
      ${kpi("Advances retired", String(t.retirements), "closed with proof of the spend")}
      ${kpi("Confirmed via x402 on buy", String(t.x402), "paid RPC check per tx")}
    </dl>`;
  return `
  <div class="imp-traction">
    <div class="imp-traction__head"><h3>Real users</h3><span class="imp-tag imp-tag--ok">${real.stores} group${real.stores === 1 ? "" : "s"} live</span></div>
    ${real.tx ? row(real, "Real users") : `<p class="imp-muted imp-traction__none">No real-user transactions yet. The first groups are onboarding now; they will show here, and on the proof page, the moment they happen.</p>`}
    <div class="imp-traction__head"><h3>Our tests</h3><span class="imp-tag">labelled “test”, never counted above</span></div>
    ${row(team, "Our tests")}
    <p class="imp-small imp-muted">Live from <a href="/proof.html">the proof page</a>. Each line there links to its transaction on Celoscan.</p>
  </div>`;
}

/** The named user, or an honest empty state. */
export function caseStudyHtml(p: Proof) {
  const real = (p.stores ?? []).filter((s) => !s.team && s.live);
  if (CASE_STUDIES.length) {
    const card = (c: CaseStudy) => `<article class="imp-card imp-case">
      <p class="imp-eyebrow">Named user</p>
      <h3>${esc(c.business)}${c.place ? ` · ${esc(c.place)}` : ""}</h3>
      <p>${esc(c.uses)}</p>
      <dl class="imp-dl"><dt>People paid</dt><dd>${c.staff}</dd>${c.changed ? `<dt>What changed</dt><dd>${esc(c.changed)}</dd>` : ""}${c.did ? `<dt>On chain so far</dt><dd>${esc(c.did)}</dd>` : ""}<dt>Their wallet</dt><dd>${addrA(c.wallet)}</dd></dl>
      ${c.quote ? `<blockquote class="imp-quote">“${esc(c.quote.text)}”<cite>${esc(c.quote.who)}</cite></blockquote>` : ""}
    </article>`;
    return `<div class="imp-cases">${CASE_STUDIES.map(card).join("")}</div>`;
  }
  return `<article class="imp-card imp-case imp-case--empty">
    <p class="imp-eyebrow">Named user</p>
    <h3>First groups onboarding</h3>
    <p class="imp-muted">${real.length ? `${real.length} group${real.length === 1 ? " is" : "s are"} live outside ours. Their story goes here once they've agreed to be named; until then we only show their transactions, on the proof page.` : "No group outside our own tests is live yet. We won't put a made-up testimonial here: the first real group appears with its name, its member count and links to its own transactions, once they agree."}</p>
  </article>`;
}

/** The agent identity card: ERC-8004 ids, the Altana wallet and the attribution tag, each checkable. */
export function identityHtml(p: Proof) {
  const stores = p.stores ?? [];
  const withId = stores.filter((s) => s.agentId);
  const tag = p.attribution ?? FACTS.attribution;
  const first = withId.find((s) => !s.team) ?? withId[0];
  return `<article class="imp-card imp-identity">
    <div class="imp-identity__head">${icon("bot")}<div><p class="imp-eyebrow" style="margin:0">Agent identity</p><h3 style="margin:0">Imprest, registered on ERC-8004</h3></div></div>
    <dl class="imp-dl">
      <dt>ERC-8004</dt><dd>${
        withId.length
          ? withId.map((s) => `<a href="${agentPage(s.agentId!)}" target="_blank" rel="noopener">Agent #${esc(s.agentId)}</a>${s.team ? ' <span class="imp-tag">test</span>' : ""}`).join(" · ")
          : "Each group wallet registers on its first agent action."
      } <span class="imp-muted imp-small">(registry ${addrA(FACTS.erc8004Registry)})</span></dd>
      <dt>Altana wallet</dt><dd>${first ? `${addrA(first.wallet)}${first.team ? ' <span class="imp-tag">test</span>' : ""}` : addrA(FACTS.teamStore.wallet) + ' <span class="imp-tag">test</span>'} <span class="imp-muted imp-small">one per group, the owner holds the only admin key</span></dd>
      <dt>Attribution tag</dt><dd><code>${esc(tag)}</code> ${copyBtn(tag, "Copy")}<br><span class="imp-muted imp-small">on every transaction (ERC-8021); the proof page checks each one</span></dd>
      <dt>Groups</dt><dd>${stores.filter((s) => s.live).length} live · first ${stores[0] ? day(stores[0].since) : "–"}</dd>
    </dl>
  </article>`;
}

export const shortHash = short;
export { txA };

const CURRENCY_OF: [RegExp, string][] = [
  [/^AR\$/, "Argentine pesos"], [/^MX\$/, "Mexican pesos"], [/^COL\$/, "Colombian pesos"], [/^R\$/, "reais"],
  [/^Rp/, "rupiah"], [/^₦/, "naira"], [/^\$/, "dollars"],
];

/**
 * Every real group, built from the public log: it appears on its own once it makes its first payout.
 * Our own test groups are never listed. A group that agreed to be named links to its story.
 */
export function groupsHtml(p: Proof): string {
  const real = p.transactions.filter((t) => !t.team && t.business);
  const names = [...new Set(real.filter((t) => t.kind === "disburse").map((t) => t.business!))];
  if (!names.length) return "";
  const named = new Set(CASE_STUDIES.map((c) => c.wallet.toLowerCase()));
  const groups = names
    .map((name) => {
      const rows = real.filter((t) => t.business === name);
      const payouts = rows.filter((t) => t.kind === "disburse");
      const closed = rows.filter((t) => t.kind === "retire").length;
      const currencies = [...new Set(payouts.map((t) => CURRENCY_OF.find(([re]) => re.test(t.detail ?? ""))?.[1]).filter(Boolean))] as string[];
      const wallet = p.stores?.find((s) => s.name === name && !s.team)?.wallet ?? null;
      return {
        name,
        wallet,
        since: Math.min(...rows.map((t) => t.created_at)),
        last: Math.max(...rows.map((t) => t.created_at)),
        people: new Set(payouts.map((t) => (t.counterparty ?? "").toLowerCase())).size,
        payouts: payouts.length,
        closed,
        currencies,
        named: !!wallet && named.has(wallet.toLowerCase()),
      };
    })
    .sort((a, b) => b.last - a.last);
  const card = (g: (typeof groups)[number]) => `<article class="imp-card imp-group">
      <h3>${esc(g.name)}${g.named ? ` <span class="imp-tag imp-tag--ok">named user</span>` : ""}</h3>
      <p class="imp-muted">On Imprest since ${day(g.since)}</p>
      <dl class="imp-dl">
        <dt>People paid</dt><dd>${g.people}</dd>
        <dt>Payouts</dt><dd>${g.payouts}${g.closed ? ` · ${g.closed} closed with proof or a return` : ""}</dd>
        <dt>Paid in</dt><dd>${esc(g.currencies.join(", ") || "dollars")}</dd>
        ${g.wallet ? `<dt>Wallet</dt><dd>${addrA(g.wallet)}</dd>` : ""}
      </dl>
    </article>`;
  return `<section class="imp-groups" aria-labelledby="groups-h">
      <p class="imp-eyebrow">Live</p>
      <h2 id="groups-h">Groups using Imprest <span class="imp-muted" style="font-size:.6em;font-weight:500">${groups.length}</span></h2>
      <p class="imp-muted">This list updates itself: a group appears once it makes its first real payout, with numbers read from its own transactions on Celo. Our own test groups are never listed.</p>
      <div class="imp-cases">${groups.map(card).join("")}</div>
    </section>`;
}
