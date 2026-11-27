# Imprest

**Petty cash that keeps its own books.** Staff ask on Telegram ("8000 diesel for generator"). An agent checks the request against limits the owner set, pays the staff member in cNGN from a float the business keeps in USD₮, and won't pay them again until they retire the advance with a receipt. At month-end the petty cash book is already done.

Built on Celo mainnet for **Agents Open for Business** (Loops House): Stablecoin Corridors (Textile FX) and Altana Smart Agentic Wallets.

## How it works

| Piece | What it does |
|---|---|
| **Owner's Altana wallet** | The float. Held by the owner's passkey; nobody else can move it. |
| **Agent session (Altana)** | 30-day key the owner grants. It may only: approve USD₮ and swap on the Textile reactor (capped per day in USD₮), and call `disburse` / `retire` on the policy. Not `setStaff`, not transfers. Revocable in one transaction. |
| **`ImprestPolicy` (our contract)** | Who can be paid and how much: only staff the owner registered, per-request and per-day caps per person, a daily cap for the whole float, and no new advance while one is unretired. "Retire your imprest" is the accounting term. |
| **Textile FX** | When the float is short of cNGN, the agent gets a firm RFQ quote and runs approve → swap → reset-approval as one atomic batch. |
| **Telegram bot + web** | Staff ask and send receipt photos; owners approve large requests with one tap; a staff web page works in MiniPay. |
| **Petty cash book** | HTML/CSV per month: every advance, what receipts support, change due, what's still open, each line linked to Celo. |
| **Proof page** | Every transaction we sent, with our own test runs labelled `team`. |

Every transaction carries an ERC-8021 tag `altana,imprest,celo_9bf0687adf2f` (Altana SDK `appCode`). Altana registers the business wallet's ERC-8004 identity on first use.

Altana bounds the dollars (session spend cap on USD₮ conversions). `ImprestPolicy` bounds the people (cNGN payouts go through the contract's caps). Neither alone is enough: Altana caps only what it sees inside `execute`, and a contract alone can't limit what an agent converts.

## Deployed (Celo mainnet)

- ImprestFactory: [`0x7e8DEA3FF18Cb2c267Fca6f0814DC2c55F1A25FC`](https://celoscan.io/address/0x7e8DEA3FF18Cb2c267Fca6f0814DC2c55F1A25FC), bound to cNGN

## Repo

```
contracts/  ImprestPolicy, ImprestFactory, tests (hardhat, solc-js)
agent/      engine, Textile + Altana wiring, Telegram bot, HTTP API, reports, tests
web/        owner setup + dashboard, staff page, proof page (Vite)
```

## Run it

Needs Node 22.13+.

```bash
npm install
cp .env.example .env            # fill TEXTILE_API_KEY and TELEGRAM_BOT_TOKEN (never commit .env)
npm test -w contracts && npm test -w agent

# once: deploy the factory (deployer key from your shell, not the repo)
DEPLOYER_PRIVATE_KEY=0x... npm run deploy:celo -w contracts
# put the printed address in .env as FACTORY_ADDRESS

npm run build -w web
npm start -w agent              # API + web on :8787, Telegram bot polling
```

Open `http://localhost:8787/owner.html`, create the business wallet with a passkey, add USD₮, set limits, switch the agent on, add staff, send them their invite link.

## Licence

MIT
