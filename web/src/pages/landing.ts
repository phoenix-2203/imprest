import "../style.css";
import "../styles/landing.css";
import { chrome } from "../ui/chrome";
import { api } from "../api";
import { FACTS, agentPage } from "../content/facts";
import { LIVE } from "../content/corridors";
import { addrA, bindCopy, esc, naira, txA } from "../ui/money";
import { usd } from "../content/currencies";
import { stamp } from "../ui/stamp";
import { reduced, whenSeen } from "../ui/motion";
import { caseStudyHtml, getProof, identityHtml, tractionHtml, type Proof } from "../ui/traction";

chrome("/");
const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector(s) as T;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ how it works: one stage, four steps

const STAGES = [
  `<div class="imp-stage imp-stage--ask"><div class="imp-bubble imp-bubble--me imp-bubble--big">120 design assets</div><div class="imp-chips" aria-hidden="true"><span class="imp-chip">Ana · paid in wBRL</span><span class="imp-chip">Web</span><span class="imp-chip">Chat</span><span class="imp-chip">Any Celo wallet</span></div></div>`,
  `<div class="imp-stage"><ul class="imp-checks" data-tick><li>Ana is in the group, paid in wBRL</li><li>R$120 ≈ $21.80, under her $50 limit</li><li>$78.20 left for her today</li><li>No advance waiting for proof</li></ul><p class="imp-stage__pay"><span class="imp-money imp-money--lg"><span class="imp-hl">R$120</span></span> wBRL to Ana's wallet ${stamp("paid", { lg: true, press: true })}</p></div>`,
  `<div class="imp-stage imp-stage--receipt"><div class="imp-slip imp-stage__slip"><b>PAID ON CELO</b><span>29 Nov 2026 · 14:32</span><span>Ana → studio.eth</span><span class="imp-stage__total">TOTAL <b>R$112</b></span><span class="imp-mono imp-small">tx 0x9f21…c4e0</span></div><div><p>Read: <b>R$112</b> to a vendor, after the advance, from Ana's wallet.</p>${stamp("retired", { lg: true, press: true })}<p class="imp-muted imp-small">R$8 change to come back. That transaction can't close another advance.</p></div></div>`,
  `<div class="imp-stage"><table class="imp-ledger imp-ledger--mini"><thead><tr><th>Date</th><th>Who · what</th><th class="imp-r">Paid</th><th class="imp-r">USD₮</th></tr></thead><tbody>
    <tr data-write><td>27 Nov</td><td>Tunde · meetup tickets</td><td class="imp-r">${naira(40000)}</td><td class="imp-r">$27.60</td></tr>
    <tr data-write><td>28 Nov</td><td>Putri · coworking pass</td><td class="imp-r">Rp250,000</td><td class="imp-r">$15.70</td></tr>
    <tr data-write><td>29 Nov</td><td>Ana · design assets</td><td class="imp-r">R$120</td><td class="imp-r">$21.80</td></tr></tbody>
    <tfoot><tr><td colspan="3">November</td><td class="imp-r">$65.10</td></tr></tfoot></table>
    <p class="imp-muted imp-small" style="margin-top:.8rem">Download as CSV or print. Every line links to its transaction on Celo.</p></div>`,
];
{
  const stage = $("#howStage");
  const tabs = [...document.querySelectorAll<HTMLButtonElement>(".imp-how__step")];
  let i = 0;
  let paused = false;
  const show = (n: number, focus = false) => {
    i = (n + STAGES.length) % STAGES.length;
    stage.innerHTML = STAGES[i];
    stage.setAttribute("aria-labelledby", `how-${i}`);
    tabs.forEach((t, k) => {
      t.setAttribute("aria-selected", String(k === i));
      t.tabIndex = k === i ? 0 : -1;
    });
    if (focus) tabs[i].focus();
  };
  tabs.forEach((t, k) => {
    t.addEventListener("click", () => show(k));
    t.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown" || e.key === "ArrowRight") (e.preventDefault(), show(i + 1, true));
      if (e.key === "ArrowUp" || e.key === "ArrowLeft") (e.preventDefault(), show(i - 1, true));
    });
  });
  const how = $("#how");
  how.addEventListener("mouseenter", () => (paused = true));
  how.addEventListener("mouseleave", () => (paused = false));
  how.addEventListener("focusin", () => (paused = true));
  show(0);
  if (!reduced()) whenSeen(how, () => setInterval(() => !paused && !document.hidden && show(i + 1), 4500));
}

// ------------------------------------------------------------------ try to fiddle it

type Step = { said: string; ok: boolean; status: string | null; reply: string; read?: { amount: number | null; reference: string | null } };
{
  const out = $("#fiddleOut");
  const buttons = [...document.querySelectorAll<HTMLButtonElement>("[data-case]")];
  for (const b of buttons) {
    b.addEventListener("click", async () => {
      buttons.forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      out.innerHTML = `<span class="imp-skel" style="height:1.2em;width:60%"></span><span class="imp-skel" style="height:1.2em;width:85%;margin-top:.6rem"></span>`;
      try {
        const r = await api<{ steps: Step[] }>(`/api/demo/fiddle/${b.dataset.case}`);
        const last = r.steps[r.steps.length - 1];
        const verdict = !last.ok ? stamp("refused", { lg: true, press: true }) : last.status === "retired" ? stamp("retired", { lg: true, press: true }) : stamp(last.status ?? "paid", { lg: true, press: true });
        out.innerHTML = `<p class="imp-eyebrow" style="margin-bottom:.75rem">Demo group · no real members</p>
          <ol class="imp-fiddle__log">${r.steps
            .map(
              (s) => `<li><p class="imp-fiddle__said"><span class="imp-muted">Alex:</span> ${esc(s.said)}</p>
                ${s.read ? `<p class="imp-fiddle__read imp-small imp-muted">Read from the receipt: ${s.read.amount != null ? usd(s.read.amount) : "no amount"}${s.read.reference ? ` · reference <span class="imp-mono">${esc(s.read.reference.slice(0, 6))}…${esc(s.read.reference.slice(-6))}</span>` : ""}</p>` : ""}
                <p class="imp-fiddle__reply"><span class="imp-muted">Imprest:</span> ${esc(s.reply)} ${s.ok && s.status === "paid" ? stamp("paid") : ""}</p></li>`,
            )
            .join("")}</ol>
          <div class="imp-fiddle__verdict">${verdict}</div>`;
      } catch (e: any) {
        out.innerHTML = `<p class="imp-out imp-out--bad">The demo didn't answer (${esc(e.message)}). Try again in a moment.</p>`;
      }
    });
  }
}

// ------------------------------------------------------------------ corridor facts, traction, identity, tracks

$("#reactor").innerHTML = addrA(FACTS.textileReactor);
$("#corridorList").innerHTML = `Pay members in: ${LIVE.map((c) => `<b>${esc(c.country)}</b> (USD₮ → ${esc(c.token)})`).join(", ")}. More as Textile FX adds corridors; the float stays in dollars.`;
$("#firstConv").innerHTML = txA(FACTS.teamStore.firstConversion.tx);

function tracks(p: Proof | null) {
  const ids = (p?.stores ?? []).filter((s) => s.agentId);
  const id = ids.find((s) => !s.team) ?? ids[0];
  const idLink = id ? `<a href="${agentPage(id.agentId!)}" target="_blank" rel="noopener">Agent #${esc(id.agentId)} on 8004scan</a>` : "registered on the first agent action";
  const real = (p?.transactions ?? []).filter((t) => !t.team);
  const realPayout = real.find((t) => t.kind === "disburse");
  const realConv = real.find((t) => t.kind === "convert");
  const line = (text: string, ev: string) => `<li><span>${text}<br><span class="imp-small imp-muted">${ev}</span></span></li>`;
  $("#tracksGrid").innerHTML = `
    <article class="imp-card"><h3>Stablecoin Corridors</h3><p class="imp-muted imp-small">Textile FX · judged by Textile and Celo Core Co.</p><ul class="imp-checks">
      ${line("USD₮ → member's currency on Textile FX, inside the product flow", `${realConv ? `real: ${txA(realConv.hash)} · ` : ""}first: ${txA(FACTS.teamStore.firstConversion.tx)} <span class="imp-tag">test</span>`)}
      ${line("Stablecoins paid to people outside the group", realPayout ? `first real payout ${txA(realPayout.hash)}` : `first payout ${txA(FACTS.teamStore.firstPayout)} <span class="imp-tag">test</span> · real users on <a href="/proof.html">the proof page</a>`)}
      ${line("Taker only: no arbitrage, no self-trading", `quotes must settle on the reactor ${addrA(FACTS.textileReactor)}`)}
    </ul></article>
    <article class="imp-card"><h3>Smart Agentic Wallets</h3><p class="imp-muted imp-small">Altana · judged by Altana</p><ul class="imp-checks">
      ${line("The agent acts from an Altana wallet on mainnet", `store wallet ${addrA(FACTS.teamStore.wallet)} <span class="imp-tag">test</span>`)}
      ${line("Session key with a spend cap, contract allowlist and expiry", `USD₮/day cap · call allowlist · 7, 30 or 90 days (<a href="#corridor">details</a>)`)}
      ${line("A revoke transaction stops the agent", `owner page → “Revoke the agent now”`)}
    </ul></article>
    <article class="imp-card"><h3>Both tracks</h3><p class="imp-muted imp-small">Shared requirements</p><ul class="imp-checks">
      ${line("Agent registered on ERC-8004", idLink)}
      ${line("Every transaction carries the attribution tag", `<code>${esc(p?.attribution ?? FACTS.attribution)}</code> · checked per row on <a href="/proof.html">the proof page</a>`)}
      ${line("Paid calls on buy (x402)", `each payout and retirement confirmed via Chainstack, $0.01 in USD₮`)}
      <li data-wait><span>Self Agent ID (recommended)<br><span class="imp-small imp-muted">not registered yet</span></span></li>
    </ul></article>`;
}

getProof()
  .then((p) => {
    $("#traction-live").innerHTML = tractionHtml(p);
    $("#identity-live").innerHTML = caseStudyHtml(p) + identityHtml(p);
    bindCopy($("#identity-live"));
    tracks(p);
  })
  .catch(() => {
    $("#traction-live").innerHTML = `<p class="imp-note imp-note--warn">Live numbers didn't load just now. <a href="/proof.html">Open the proof page</a> to see every transaction.</p>`;
    tracks(null);
  });
