# Imprest

**Petty cash that keeps its own books.**

Staff ask for petty cash on Telegram: *"8000 diesel for generator"*. An agent checks the request against limits the owner set, pays the staff member in **cNGN** from a float the business keeps in **USD₮**, and won't pay them again until they **retire** the advance with a receipt. Every payment and retirement is on Celo. At month-end the petty cash book is already written.

Built on Celo mainnet for **Agents Open for Business** (Loops House) · Tracks: **Stablecoin Corridors (Textile FX)** and **Altana Smart Agentic Wallets**.

---

## The problem

Almost every small Nigerian business runs on petty cash: diesel for the generator, transport, a quick repair, office supplies. The owner hands out cash or makes transfers; staff are meant to bring receipts.

- Money leaks. Receipts go missing, or the same receipt shows up twice.
- Month-end is guesswork: nobody can say where the cash went.
- The float loses value while it sits in naira.
- When someone leaves, there's no clean way to cut them off.

"Imprest" is the accounting name for the fix accountants already use on paper: a fixed float, topped up, with every advance *retired* against a receipt. Imprest the app enforces it with a contract and runs it with an agent.

## How it works

```
Staff (Telegram / web)          Agent (Imprest)                         Celo mainnet
"8000 diesel for gen"  ──►  parse · check limits ──────────────►  ImprestPolicy.disburse  ──► cNGN to staff
                            float short of cNGN? ─► Textile FX RFQ ─► USD₮ → cNGN (one atomic batch)
receipt photo          ──►  OCR · rules · owner review ──────────►  ImprestPolicy.retire (receipt hash)
                            confirm each tx via Chainstack on buy (x402, USD₮)
Owner (Telegram / web)      approve big requests · accept/reject doubtful receipts · revoke the agent
```

| Piece | What it does |
|---|---|
| **Owner's Altana wallet** | The float, in USD₮. Created with a passkey in the browser; the owner holds the only admin key. |
| **Agent session (Altana)** | A 30-day key the owner grants. It may only approve USD₮, swap on the Textile reactor (capped per day in USD₮), and call `disburse` / `retire` on the policy. Not `setStaff`, not token transfers. Revoked in one transaction. |
| **`ImprestPolicy` (our contract)** | Who can be paid and how much: only staff the owner registered, per-request and per-day caps per person, a daily cap for the whole float, and **no new advance while one is unretired**. |
| **Textile FX** | When the float is short of cNGN, the agent takes a firm RFQ quote and runs approve exact amount → swap → reset approval as one atomic batch. Refuses quotes from an unknown reactor. Requests below Textile's minimum buy the minimum; the rest stays in the float. |
| **Receipt checks** | OCR, then rules: the amount must be on the receipt and match what staff typed, can't exceed the advance, must have a date on or after the advance, must look like a receipt (shop/recipient, date, reference, payment words). One receipt, one advance: its NIBSS session ID / reference can't retire a second advance. Anything doubtful goes to the owner with the photo. |
| **x402 on buy** | After every payout and retirement the agent pays $0.01 (USD₮) to Chainstack on buy to confirm the transaction onchain, independently of its own RPC. |
| **Bills, no cash at all** | Staff tap 📱 airtime or 💡 light in Telegram, confirm, and the float pays the biller over **x402** (AbaPay, USD₮ on Celo, signed by the agent's session key). Same limits and owner approval; the biller's confirmation (and meter token) is the receipt. |
| **Petty cash book** | Month-end HTML/CSV: every advance, what the receipts support, change owed back, what's still open, each line linked to Celo. |
| **Proof page** | Every transaction we sent (conversions, payouts, retirements, bills, revokes), our own tests labelled `team`, x402-confirmed ones marked; each visitor's browser checks the attribution tag itself. |
| **Owner dashboard** | Float, today's spend against the team cap, a *Needs you* queue to approve requests and accept or reject doubtful receipts from the web (staff are told on Telegram), agent key days left with a Telegram warning 3 days before expiry, one-tap revoke. |
| **Staff app** | Phone-first web app (works inside MiniPay): ask, see the rule checks, snap the receipt, confirm the amount Imprest read, return change from any wallet. |
| **Try to fiddle it** | On the landing page, the real request and receipt rules run against a throwaway demo store: over the limit, a second advance, a reused receipt, a stranger. Nothing is sent on Celo. |

### Two layers of limits, on purpose

Altana caps what the agent can *convert* (USD₮ per day) and which contracts it can call, but it can't say *which people* get paid, and it only sees spending inside `execute`. `ImprestPolicy` caps the *people*: registered staff, per-person and float caps, receipt gating. Together, a compromised agent key can't pay anyone the owner didn't register, can't pay more than their limits, and can't convert more than the owner's daily USD₮ cap.

### What it doesn't claim

A carefully edited receipt can't be detected by OCR. Imprest makes fraud **small, slow and visible** instead: exposure is capped per person onchain, one receipt per advance, every retired receipt goes to the owner's phone, and every naira is on a public ledger.

## Screens

| Landing | Staff app (sample data) |
|---|---|
| ![Landing](docs/design/landing.png) | ![Staff app](docs/design/staff.png) |
| **Try to fiddle it** | **Proof** |
| ![Try to fiddle it](docs/design/fiddle.png) | ![Proof page](docs/design/proof.png) |

Design notes: [docs/design/BRIEF.md](docs/design/BRIEF.md).

## Roadmap

- More corridors: staff paid in other local stablecoins as Textile FX adds them; the float stays in dollars (`web/src/content/corridors.ts`).
- Cash-out to a bank account once Textile's ramp supports Celo.
- More bills through AbaPay: data, cable TV, exam PINs.

## Live on Celo mainnet

| | Address / tx |
|---|---|
| ImprestFactory | [`0x7e8DEA3FF18Cb2c267Fca6f0814DC2c55F1A25FC`](https://celoscan.io/address/0x7e8DEA3FF18Cb2c267Fca6f0814DC2c55F1A25FC) |
| Test store wallet (Altana, team) | [`0xB8CF50adcd23ab9DA5987033be829c99f0299F21`](https://celoscan.io/address/0xB8CF50adcd23ab9DA5987033be829c99f0299F21) |
| Test store policy (team) | [`0x912784F74e70B81d82E41ff60FdbCBDfB289E4d8`](https://celoscan.io/address/0x912784F74e70B81d82E41ff60FdbCBDfB289E4d8) |
| First Textile conversion (team) | [`0x5aad…840d`](https://celoscan.io/tx/0x5aad7d9751f211b3016b83ae77f0ba18aafa21d7df814c4e2b7c2a19dba1840d): 1.389 USD₮ → ₦2,000 cNGN |
| First payout (team) | [`0xd457…7b60`](https://celoscan.io/tx/0xd457ae63293c67b069a3af3d70dedc51222af0f121750924031f18233ef27b60) |

Every transaction carries the ERC-8021 tag `altana,imprest,celo_9bf0687adf2f` (Altana SDK `appCode`; read with `verifyIntents` in `celo-org/attribution-tags`). Altana registers each store wallet's ERC-8004 identity on first use. Transactions from real users are listed on the proof page.

## Track requirements

**Stablecoin Corridors (Textile FX)**
- Tagged Textile FX conversion USD₮ → cNGN on mainnet, inside the product flow ✓
- Local stablecoin (cNGN) payments to recipients outside the team (staff) ✓
- ERC-8004 identity ✓ · no arbitrage, no self-trading, Imprest is a taker only ✓

**Altana Smart Agentic Wallets**
- Agent acts from an Altana wallet on mainnet ✓
- Session key with a spend cap, contract allowlist and expiry ✓
- Revoke transaction stops the agent (owner page → *Revoke the agent now*) ✓
- ERC-8004 identity ✓

## Repo

```
contracts/  ImprestPolicy, ImprestFactory + tests (hardhat, solc-js)
agent/      engine, Textile + Altana + buy wiring, Telegram bot, HTTP API, receipts, reports + tests
web/        owner setup & dashboard, staff page (works in MiniPay), proof page (Vite)
deploy/     systemd unit, Caddy example, VPS guide
```

Tests: 9 contract, 37 agent (`npm test -w contracts && npm test -w agent`).

## Run it

Needs Node 22.13+.

```bash
npm install
cp .env.example .env            # TEXTILE_API_KEY, TELEGRAM_BOT_TOKEN, FACTORY_ADDRESS (never commit .env)
npm run build -w web
npm start -w agent              # API + web on :8787, Telegram bot polling
```

Open `/owner.html`, create the store wallet with a passkey, add USD₮, set limits, switch the agent on, add staff and send them their invite link. Hosting: see `deploy/README.md`.

## Licence

MIT
