import { $, api, esc, header, short } from "./shared";

header("/proof.html");
const app = $("#app");

api("/api/proof").then((p) => {
  const real = p.transactions.filter((t: any) => !t.team);
  app.innerHTML = `
  <h1>Proof</h1>
  <p class=lead>Every transaction Imprest has sent on Celo mainnet. Each carries our ERC-8021 attribution tag. Our own test runs are labelled "team" and never counted.</p>
  <div class=kpis><div>Businesses live<b>${p.businesses}</b></div><div>Staff paid<b>${p.staffPaid}</b></div><div>Transactions (users)<b>${real.length}</b></div><div>Checked via x402 on buy<b>${p.paidChecks ?? 0}</b></div></div>
  <div class=card><table><thead><tr><th>When</th><th>Business</th><th>What</th><th>Detail</th><th>Who</th><th>Tx</th></tr></thead><tbody>
  ${p.transactions
    .map(
      (t: any) => `<tr><td>${new Date(t.created_at * 1000).toISOString().slice(0, 16).replace("T", " ")}</td><td>${esc(t.business ?? "")}</td>
      <td>${esc(t.kind)}${t.team ? ' <span class=pill>team</span>' : ""}${t.verified === 1 ? ' <span class="pill retired" title="Confirmed independently via Chainstack on buy, paid over x402">✓ x402</span>' : ""}</td><td>${esc(t.detail ?? "")}</td>
      <td class=mono>${t.counterparty ? short(t.counterparty) : ""}</td><td><a class=mono href="https://celoscan.io/tx/${esc(t.hash)}" target=_blank>${short(t.hash)}</a></td></tr>`,
    )
    .join("") || `<tr><td colspan=6 class=muted>No transactions yet.</td></tr>`}
  </tbody></table></div>`;
});
