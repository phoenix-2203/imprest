# Imprest

**Treasuries got multisigs. Petty cash got an agent.** Shared money with proof of every spend.

One dollar float for a team, DAO or community. Members ask for what they need in their own currency: *"50 team lunch"* in reais, *"10,000 venue deposit"* in naira, *"20 domain"* in dollars. An agent checks the request against limits a contract enforces, buys the member's currency on Textile FX from the group's own wallet, and pays them. It won't pay them again until they **prove the spend**, with the vendor payment's transaction hash or a receipt photo. Every payment, every swap and every proof is on Celo, and the group's book writes itself.

Built on Celo mainnet for **Agents Open for Business** (Loops House) · Tracks: **Stablecoin Corridors (Textile FX)** and **Altana Smart Agentic Wallets** · ERC-8004 agent **[#10224](https://8004scan.io/agents/celo/10224)**

Live: [imprest.duckdns.org](https://imprest.duckdns.org)

**▶ Demo video (3 min):** [youtu.be/odH_-qzK8l8](https://youtu.be/odH_-qzK8l8)

[![Imprest demo video: Treasuries got multisigs. Petty cash got an agent.](https://img.youtube.com/vi/odH_-qzK8l8/maxresdefault.jpg)](https://youtu.be/odH_-qzK8l8)

---

## The problem

Crypto teams, DAOs, communities, hackathon crews and remote contributors keep their money in dollars and spend it everywhere else.

- **Small spends are a pain.** A domain, a venue deposit, a team lunch: someone waits days for multisig signers, or fronts the money and waits weeks to be paid back.
- **Everyone is paid in the wrong currency.** The treasury holds USD₮, the vendor in Lagos or São Paulo wants naira or reais, and the member absorbs the conversion.
- **Nobody can prove where it went.** Receipts go missing, or one receipt covers two claims. Month-end is guesswork.
- **There's no clean way to cut someone off.** When a contributor leaves, their access to the group wallet doesn't.

"Imprest" is the accountant's name for the fix that has worked on paper for a century: a fixed float, topped up, with every advance *retired* (closed) against proof of the spend. Imprest the app enforces it with a contract, runs it with an agent, and pays each member in their own money.

## How it works

```
Member (web / Telegram)        Agent (Imprest)                                Celo mainnet (one atomic batch)
"50 team lunch" (in R$)  ──►  parse · firm Textile quote (group wallet as taker)
                              · check limits in dollars · owner approval if large
                                                                   ──►  ImprestTeam.mark(wBRL)
                                                                        USD₮ approve → Textile swap → reset approval
                                                                        ImprestTeam.advance → wBRL to the member
vendor tx hash / receipt ──►  read it on Celo (or OCR the photo) · rules ──►  ImprestTeam.retire (proof hash)
Owner (web / Telegram)        approve big requests · check doubtful receipts · revoke the agent in one tap
```

| Piece | What it does |
|---|---|
| **Group wallet (Altana)** | The float, in USD₮. Created with a passkey in the browser; the owner holds the only admin key. Listed on ERC-8004 as agent #10224. |
| **Agent key (Altana session)** | A key the owner grants for 7, 30 or 90 days. It may only approve USD₮, swap on the Textile reactor (capped per day in USD₮), and call `mark` / `advance` / `retire` in the group contract. Keys granted now may also approve each payout currency to Textile, to sell money members send back, each capped per day at the USD₮ cap converted at the day's rate (the wallet revokes every approval at the end of the batch and counts the real balance drop). Not `setMember`, not token transfers. Revoked in one transaction; a fresh key is issued after a revoke. |
| **`ImprestTeam` (our contract)** | Who can be paid, in what, and how much: only members the owner registered, per-request and daily caps per member and a daily cap for the group, **all in dollars**, and **no new advance while one is still open**. For any currency but USD₮ it measures what the group wallet really spent between `mark` and `advance` (balance changes, in the same transaction), so the agent can't understate a payout, and tokens bought earlier can't be passed off as a free one. The contract never holds money. |
| **Textile FX** | Firm RFQ quote for the exact amount the member asked for, with the group wallet as taker, so Textile sees the float's own dollars. One quote per request: the price the limits were checked on is the price paid. Refuses quotes from any reactor but Textile's. Seven payout currencies: USD₮, cNGN, IDRX, wBRL, wARS, wMXN, wCOP. |
| **Paid in any currency, per request** | Each member has their own payout currency, and can pick another for one request (a dollar subscription from a naira member), on the web or in Telegram, or just type it: `$20 claude`, `R$50 lunch`. Limits stay in dollars; change is owed in the currency of the advance it came from. |
| **Return it in full** | An advance that wasn't needed goes back whole: the member sends it to the group wallet (from any wallet, or pastes the hash) and it closes as *returned in full*, with the return as its proof. Returned local currency is swapped back to USD₮ on Textile straight away (Textile quotes it with an exact sell amount), by the agent where its key allows it, otherwise with one passkey tap on the owner page. Textile's ~$1 minimum: smaller amounts wait for the next return. |
| **Proof of spend** | Best: the member pays the vendor from their own wallet and pastes the transaction hash; Imprest reads it on Celo (from their wallet, in the advance's currency, to someone outside the group, after the advance, not more than it, never used before). Or a receipt photo. A photo can't prove a payment by itself, so it closes an advance on its own only when it's for exactly the advance, dated after it and looks like a real receipt (one receipt per advance). Anything else goes to the owner with the photo, what the member says they spent and what we read: the owner accepts (less than the advance: the rest is owed back or forgiven; more: the group owes the member and pays it back with one tap, closed in the same transaction) or rejects it (the advance stays open). Change owed blocks new requests until it's back or forgiven. Every outcome is on the receipt, the statements, the monthly book and the proof page, including decisions that send nothing on Celo.  The owner chooses what counts as proof: either, a receipt photo only (a hash could be a payment to a friend), or a transaction hash only; sending unused money back always works. |
| **Owner dashboard** | Add several members at once and sign once with the passkey. Five tabs (a bottom bar on phones, a sidebar on desktop). **Home**: float and today's spend against the group cap, the group wallet with copy and QR, returned money to swap back to USD₮. **Needs you**, with an unread-style count: approve big requests, accept or reject receipts (setting what was spent, and whether change is owed or forgiven), pay members back for over-spends. **Members**: payout currency, dollar limits, invite links, forgive change. **Activity**: every request, the PDF statement and the CSV. **Settings**: limits, the AI helper, Telegram, ERC-8004 registration, moving money out and the one-tap revoke. It refreshes itself while open, so a receipt sent on Telegram appears within seconds. |
| **Telegram bot** | Members tap a menu or just write ("I need 20 dollars for hosting"); *📋 My status* lists open advances, receipts with the owner, change to send back and anything the group owes them. Owners get every payout, and approve requests or settle receipts with buttons. |
| **Member page** | Phone-first. Ask in their own currency with the live rate and a dollar check as they type, see the rule checks, prove the spend, return change from any wallet. |
| **Receipts and records** | A printable receipt for every payout (amount, cost to the group, rate, proof, change, links to Celo), a PDF statement and a CSV of every payout so far, for the owner (whole group) and each member (their own), and a monthly spending book. |
| **AI helper (Groq, optional)** | Members can write to the bot in their own words ("abeg I need 20 dollars for hosting", "it came to 5.40") and a Groq model reads what they mean, and reads receipt photos for the owner (a total, not an invoice number). It never decides: it picks one action from a fixed list, money moves only after the member taps Yes and goes through the same limits and contract, its replies can't contain numbers it wasn't given, addresses or links, a pasted recovery phrase is caught before anything is sent, and if Groq is down the bot falls back to its own parser. Off per group from the owner page, or for everyone with `AI_CHAT=off`. Messages and receipt photos are sent to Groq to do this. |
| **x402 on buy** | Every transaction the agent sends is confirmed independently of its own RPC: it pays Chainstack on buy $0.01 in USD₮ over x402 per check, signed from Imprest's own small x402 wallet. Each payout is checked seconds after it lands; anything not yet confirmed (older transactions included) is checked in one batched call, up to 2,000 per cent. The proof page shows ✓ x402 on each. |
| **Proof page** | Every transaction Imprest sent: payouts, receipts, returns and swap-backs to USD₮ (Textile in both directions), each x402-confirmed. Our own tests are labelled `test` from the current list of our wallets, never counted as real use; each visitor's browser checks the attribution tag itself. |
| **Try to fiddle it** | On the landing page, the real request and receipt rules run against a throwaway demo group: over the limit, a second advance, a reused receipt, a stranger. Nothing is sent on Celo. |

### Two layers of limits, on purpose

Altana limits what the agent's key can do: which contracts and functions it can call, and how much USD₮ it can move per day. `ImprestTeam` limits the people: who can be paid, in which currencies, how much in dollars, and whether they still owe proof. A leaked agent key can't pay anyone the owner didn't register, can't pay more than their limits, and can't move more than the owner's daily USD₮ cap.

### What it doesn't claim

A carefully edited receipt photo can't be caught by reading it. That's why the vendor transaction hash is the main proof, and why exposure is capped per member on chain, one proof closes one advance, every proof reaches the owner, and every payment is on a public ledger. Fraud stays small, slow and visible.

## Named users

Four groups outside our team use Imprest on Celo mainnet, each named with their consent. Every claim below links to their own wallet; their transactions are on the [proof page](https://imprest.duckdns.org/proof.html), tagged *real user* and x402-confirmed.

**Mini Kitchen**, a Web3 community whose members work together and help each other, shares the cost of bills like VPS hosting, Discord, Claude and other subscriptions. Before, paying waited until a dev or team member was around, with the money sitting in one person's wallet; now it sits in the group's float. So far: ₦60,000 for their Claude plan, ₦9,900 for X Premium, ₦3,000 for Discord Nitro and $2 of gas for a mint, each closed with a receipt. A ₦5,000 advance they didn't need came back in full and was swapped back to USD₮ through Textile within seconds. Five advances, five closed. Group wallet: [`0x9511…2DBb`](https://celoscan.io/address/0x951121D4eb582B9a964eBEc9c16BC29E48892DBb).

> "Paying our bills used to mean waiting until a dev or team member was around. With Imprest, the money doesn't sit in one person's wallet while we wait. We've already used it to pay some of our December bills, and honestly, we like it."
> — Team member (CM), Mini Kitchen

**Ojajuni Family Pot**, a family: Mum funds one pot, and her two sons in school ask for what they need from their phones. They used to have to reach her first; now they're paid in seconds within her limits and send proof of what they bought. So far: ₦11,500 for school manuals and ₦2,000 for airtime, both closed with receipts (Mum forgave ₦1 of unspent change). The family's float is its own registered agent, ERC-8004 #10336. Group wallet: [`0xf3e4…2A8C`](https://celoscan.io/address/0xf3e4b55847B36DE60BC427A09782F07F536d2A8C).

> "I love that I don't have to be available before the kids get their money. I really enjoyed the process."
> — Mrs Ojajuni, Mom

**Francis' Giveaway Float**, a community giveaway sponsored by Francis: members claimed a small advance each, first come, first paid. Five members were paid within four minutes of the float opening, each in the currency they chose (naira, Argentine pesos or USD₮), for airtime, data, lunch, food and a battery. Payouts are lined up one at a time per group, so simultaneous claims don't collide. Group wallet: [`0x2353…dd33`](https://celoscan.io/address/0x23537A98006374fea6937606Ce22E85Bd19Bdd33).

> "Running the giveaway with Imprest was fun and easy. I didn't have to swap and send local currencies to people in different regions: each community member claimed in their own currency, and I never had to swap anything for them."
> — Francis, sponsor

**Quabnix Labs** (Nigeria), two partners who build for hackathons, paid for the VPS behind their build. Before, whoever ran short had to ask the other partner for money every time a subscription came due. Now they keep one shared float that both can top up, draw from it whenever a development cost comes up, and every payment comes with proof.

> "We just fund the float and take what we need for the build, and everything is transparent, with proof for every payment."
> — Quab, Co-founder, Quabnix Labs

Group wallet: [`0xec509…089e`](https://celoscan.io/address/0xec509acEb3A67083F701fa330cD5b0F4cBDb089e).

## Live on Celo mainnet

| | Address / tx |
|---|---|
| ImprestTeamFactory | [`0xa369d07abcbe52f7f4a0749f16ce6c68d16c43ea`](https://celoscan.io/address/0xa369d07abcbe52f7f4a0749f16ce6c68d16c43ea) |
| Group wallet (Altana, our own test group) · ERC-8004 #10224 | [`0x2aD342e0E8BcEAA2e4E31A29250b0b5800de52a0`](https://celoscan.io/address/0x2aD342e0E8BcEAA2e4E31A29250b0b5800de52a0) |
| Its group contract | [`0x50a8e937b4864d60820d50c226f08528e05d2540`](https://celoscan.io/address/0x50a8e937b4864d60820d50c226f08528e05d2540) |
| First payout (our test group): R$5.70 wBRL via Textile, cost $1.02 | [`0x67a8…bf38`](https://celoscan.io/tx/0x67a865ab32e7bbb0c3f6e4c844798aaf37135511e58fc73b41752cb7b299bf38) |
| Its proof of spend, closed on chain | [`0xfcf8…e535`](https://celoscan.io/tx/0xfcf8be05dbce35d9f701905d88a5fbdb66d763fa45ac0dcb25694fa92e24e535#eventlog) |
| Textile LimitOrderReactor | [`0xa9AA0a64769cBed4d3B1Ceb4Df01CdE915C235b3`](https://celoscan.io/address/0xa9AA0a64769cBed4d3B1Ceb4Df01CdE915C235b3) |

Earlier, naira-only version (v1, still supported for existing stores): ImprestFactory [`0x7e8D…25FC`](https://celoscan.io/address/0x7e8DEA3FF18Cb2c267Fca6f0814DC2c55F1A25FC), first conversion [`0x5aad…840d`](https://celoscan.io/tx/0x5aad7d9751f211b3016b83ae77f0ba18aafa21d7df814c4e2b7c2a19dba1840d) (1.389 USD₮ → ₦2,000 cNGN).

Every transaction carries the ERC-8021 tag `altana,imprest,celo_9bf0687adf2f` (Altana SDK `appCode`; read with `verifyIntents` in `celo-org/attribution-tags`). Celoscan shows Altana's relayer as the sender; the signer is the group wallet. Transactions from real users are listed on the [proof page](https://imprest.duckdns.org/proof.html).

## Track requirements

**Stablecoin Corridors (Textile FX)**
- Textile FX conversions inside the product flow, USD₮ → the member's currency (cNGN, IDRX, wBRL, wARS, wMXN, wCOP), tagged, on mainnet ✓
- Local stablecoin payouts to people outside the group wallet (members) ✓
- Taker only: no arbitrage, no self-trading; quotes must settle on Textile's reactor ✓
- ERC-8004 identity (#10224) ✓

**Altana Smart Agentic Wallets**
- The agent acts from a non-custodial Altana wallet on mainnet ✓
- Session key with a USD₮ spend cap, a contract and function allowlist, and an expiry, enforced on chain ✓
- One revoke transaction stops the agent (owner page → *Revoke the agent now*); a new key is issued afterwards ✓
- Pays its own way over x402 (Chainstack on buy) inside the cap ✓
- ERC-8004 identity (#10224) ✓

## Screens

| Landing | Member page |
|---|---|
| ![Landing](docs/design/landing.png) | ![Member page](docs/design/staff.png) |
| **Try to fiddle it** | **Proof** |
| ![Try to fiddle it](docs/design/fiddle.png) | ![Proof page](docs/design/proof.png) |
| **Owner dashboard** | **Owner, on a phone** |
| ![Owner dashboard](docs/design/owner.png) | ![Owner dashboard on a phone](docs/design/owner-phone.png) |

Design notes: [docs/design/BRIEF.md](docs/design/BRIEF.md).

## Repo

```
contracts/  ImprestTeam + ImprestTeamFactory (v2, any currency), ImprestPolicy + ImprestFactory (v1), tests (hardhat)
agent/      engine, Textile + Altana + buy wiring, Telegram bot, HTTP API, receipts and records, reports + tests
web/        landing, owner setup & dashboard, member page, proof page (Vite)
deploy/     systemd unit, Caddy example, VPS guide
```

Tests: 16 contract, 110 agent, including a 20-member simultaneous-claim test (`npm test -w contracts && npm test -w agent`).

## Run it

Needs Node 22.13+.

```bash
npm install
cp .env.example .env            # TEXTILE_API_KEY, TELEGRAM_BOT_TOKEN, PUBLIC_URL (never commit .env)
npm run build -w web
npm start -w agent              # API + web on :8787, Telegram bot polling
```

Open `/owner.html`, create the group wallet with a passkey, add USD₮ and a little CELO, set limits, switch the agent on, add members with their payout currency and send them their link. Hosting: see `deploy/README.md`.

## Roadmap

**Next up**

- **Bills paid straight to the biller**: airtime, data, electricity, cable TV and education PINs, paid from the group's float to bill-payment agents such as AbaPay and Toppa over x402, signed by the group's Altana wallet inside its session-key cap. The biller's confirmation is the receipt, so nothing has to be proven by hand, and members never need to touch crypto. Our first version (built for naira stores, switched off with `BILLS=on` while AbaPay was paused) needs bill amounts checked against groups' dollar limits and an x402 permission in new agent keys.
- **Payouts straight to a local bank account**: a member can choose to be paid in naira to their bank (and other local accounts as rails open), not only to a wallet, through Textile Ramp as it reaches Celo (with Busha it already sells cNGN to a naira account on BNB Chain and Base) or a licensed transfer partner. Until then, a member can take USD₮ on Celo to a Nigerian bank from MiniPay.
- **Families**: a parent funds the float and sets each child's limits; school data, airtime and transport paid with a receipt, or straight to the biller once bills are on.

Deliberately left out of the hackathon build, each needing a decision a group owner should make, not a default:

- **Personal advances** (salary advance, recovered from the member's next payout): blocked from new spending until repaid, with an owner-only override signed with the passkey, time-limited, shown on the proof page and enforced in the group contract.
- **Work claims** (pay for work done, after the fact): always owner-approved; the deliverable (a link, a file, a post) is the proof, or the owner's signed approval when there is none. Separate from expense advances.
- **Tax and fee tolerance, and netting**: accept a receipt a little over the advance (VAT, card fees) within an owner-set band, reimbursed with the next advance; take unspent change off the next advance instead of chasing it; write off dust.
- More dollar tokens for the float (USDC, USDGLO) once Textile quotes them on Celo; today its Celo corridors are USD₮ only.
- More payout currencies as Textile FX adds corridors; the float stays in dollars.

## Licence

MIT
