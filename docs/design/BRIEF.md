# Imprest UI: design brief

## Direction: "The petty cash book, alive"

"Imprest" is an accountant's word, so the product looks like the things an accountant trusts: the **ledger book**, the **receipt slip** and the **rubber stamp**, made checkable by Celo. Not crypto neon. The references are a good bank statement, a Nigerian cash book from a stationer, a security-printed banknote and a well-set financial newspaper.

Why this works for each person:

- **Owner**: it looks like their own books, only kept for them. Familiar beats clever when money is involved.
- **Staff**: one big figure (what they can ask for now), one big input, and a stamp that says what happened. Nothing to learn.
- **Judge**: every claim sits next to its proof (a Celoscan link, an 8004scan link, a tag check), and team tests are always separated from real use.

Signature details, at most one or two per screen:

| Detail | Where | Rule |
|---|---|---|
| Ledger ruling, double rule under totals | tables, the book, proof | 1 px `--rule`; totals get a 3 px double border |
| Receipt slip with a perforated top edge | receipts, the open advance, results | paper tone, radial-gradient perforation |
| Rubber stamp for status | PAID, RETIRED, NEEDS REVIEW, REFUSED, OPEN, PENDING | mono uppercase, inked border, rotated −3° to −6°, 150 ms press; always carries words |
| Highlighter swipe | the one key figure per screen | `--highlight` swipe behind the number |
| Banknote guilloché | hero, float card | generated SVG line pattern, ≤ 6% opacity |

## Tokens

Light is the default; dark follows the device; `html[data-theme]` overrides; the toggle is stored in `localStorage`.

| Token | Light | Dark | Use |
|---|---|---|---|
| `--paper` | `#F6F3EA` | `#0E1411` | page |
| `--paper-2` | `#ECE6D6` | `#131B17` | bands, sunken |
| `--card` | `#FFFDF8` | `#17201B` | cards, slips |
| `--rule` | `#DDD5C3` | `#26322C` | ledger lines (decorative) |
| `--field` | `#8E8571` | `#6B7B72` | input borders (≥ 3:1) |
| `--ink` | `#14201A` | `#ECE7DB` | text |
| `--ink-2` | `#4B5A51` | `#B4BDB5` | secondary text |
| `--green-700` | `#0E5A41` | `#58C795` | primary, money |
| `--green-500` | `#1A7A53` | `#3FAE7B` | gradient partner |
| `--highlight` | `#F3EA6A` | `#E6DC5A` at 35% | highlighter |
| `--stamp-red` | `#A8381F` | `#F07A63` | refused, revoke |
| `--amber` | `#8A5508` | `#E2A64A` | review, pending |

Contrast checked by formula (WCAG 2.1): body text ≥ 13:1, `--ink-2` ≥ 5.8:1, green ≥ 6.5:1, red ≥ 5.2:1, amber ≥ 4.98:1 on every background in both themes; white on the primary gradient ≥ 5.3:1. The amber, red and green-500 from the first draft of the brief failed on `--paper-2` and were darkened.

Gradient: `linear-gradient(135deg, var(--green-500), var(--green-700))`, at most twice per screen (primary button, float card edge or logo).

## Type

| Role | Face | Size |
|---|---|---|
| Display, big amounts | Newsreader (variable, weight 400–600), italic for emphasis | hero 88 / 44 px (desktop / 360 px), h2 40 / 30, amount 56 / 40 |
| UI | Geist (variable) | 16 px base, 1.5; small 14; label 13 |
| Figures, refs, stamps | Geist Mono (variable) | 13–15 px, `tabular-nums` |

Self-hosted woff2, subset to Latin with fonttools, `font-display: swap`. Geist has no ₦ or ₮ glyph, so they fall back to the system sans; Newsreader carries its own ₦ (a one-glyph subset) so display amounts stay in one face.

Money: `₦8,000` (kobo only when non-zero), `12.40 USD₮`, addresses `0x7e8D…25FC` with copy.

## Shape and motion

8 px grid, max width 1120 px. Radii: cards 14, inputs 10, chips 999, stamps 4. Depth from tone plus a 1 px rule; one soft shadow for floating things. Motion 150–250 ms ease-out: numbers tick, ledger rows write in, stamps press. All of it is off under `prefers-reduced-motion`.

## Components (`web/src/ui/`, classes prefixed `imp-`)

`chrome` (header, theme toggle, footer) · `money` (naira, usd, short address, copy) · `stamp` · `ledger` (table helpers, totals) · `slip` (receipt card) · `meter` · `stepper` · `toast` (aria-live) · `icons` (inline Lucide paths) · `guilloche` · `count` (number tick) · `skeleton`.

No bare global utility classes except the old ones kept for the server pages until they are restyled.

## Layouts (text wireframes)

**Landing**
```
[logo]                         Owners · Proof · Fiddle it   [◐]
H1  Petty cash that keeps *its own books.*     ┌ phone: chat ┐ ┌ ledger card ┐
sub · [Set up for my business] [See every tx]  │ 8000 diesel │ │ row writes in│
                                               └─────────────┘ └ stamp RETIRED┘
Problem: 4 short lines with small figures
How it works: [ illustration changes ] 1 Ask · 2 Checked and paid · 3 Retire · 4 Book
Who's who: Owner | Staff | Agent | Contract   (can / can't)
Try to fiddle it: 5 buttons → stamped result slip   "Demo store · no real staff"
Float in dollars, paid in naira: USD₮ → Textile FX → cNGN, real first conversion
Traction strip (real users | team, separate) · Named user (or honest empty state) · Agent identity card
Track checklist: Textile | Altana | shared ERC-8004   each line → evidence
FAQ · final CTA · footer
```

**Staff (360 px first)**
```
Ade Stores · petty cash
Hi Tunde
Up to ₦10,000 · ₦25,000 left today      ← highlighted figure
[ 8000 diesel for generator      ] [Ask]  chips: diesel · transport · printer ink
result slip: checks tick → PAID stamp
Open advance slip: ₦8,000 diesel · 2 days open · [Snap the receipt]
Change to return (if any) · wallet picker
History: stamped rows
footer note
```

**Proof**
```
H1 Every transaction Imprest sent
traction strip · agent identity card
filters: type · real/team · month
ledger: date · store · type · detail · amount · who · x402 ✓ · tag ✓ · tx
totals row with double rule
what each type proves
```

**Owner**: setup stepper (wallet → fund with QR and live balance → limits with "what the agent can and can't do" → switch on); dashboard: float card (USD₮, cNGN, today vs cap meter, agent status and days left) → Needs you → Staff → The book → Bills → Settings → Agent identity → Move money out → Danger zone.

**Book and receipt (server)**: letterhead, period, totals with double rule, ledger, short hashes; A4 print styles.

## Data honesty

Every number comes from `/api/proof`, `/api/me`, `/api/staff/…` or the chain. Anything else is labelled "example". The fiddle panel runs the real engine against an in-memory demo store and never shows a transaction hash.

## Countries and currencies

Imprest is not Nigeria-only. Copy says "local stablecoin" and "local money"; the live corridor (Nigeria, USD₮ → cNGN) is named as the first one, never as the only one. Corridors live in `web/src/content/corridors.ts`; a new one is a config line once Textile FX and the agent support it. Examples avoid place names. Figures from real data keep their real currency (₦ for cNGN payouts).
