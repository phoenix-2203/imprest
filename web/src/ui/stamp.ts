import { esc } from "./money";

/** Status shown as a rubber stamp. Always carries words, never colour alone. */
const WORDS: Record<string, string> = {
  paid: "Paid",
  retired: "Retired",
  review: "Needs review",
  pending_approval: "Waiting for owner",
  approved: "Approved",
  rejected: "Declined",
  failed: "Failed",
  refused: "Refused",
  open: "Open",
  on: "Agent on",
  off: "Agent off",
};
const KIND: Record<string, string> = { pending_approval: "pending", approved: "pending", rejected: "rejected" };

export function stamp(status: string, opts: { label?: string; lg?: boolean; press?: boolean; rot?: number } = {}) {
  const kind = KIND[status] ?? status;
  const rot = opts.rot ?? -3 - (status.length % 3);
  return `<span class="imp-stamp imp-stamp--${esc(kind)}${opts.lg ? " imp-stamp--lg" : ""}" style="--rot:${rot}deg"${opts.press ? " data-press" : ""}>${esc(opts.label ?? WORDS[status] ?? status.replace(/_/g, " "))}</span>`;
}
