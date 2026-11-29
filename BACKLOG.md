# Backlog

Things to fix or build, in rough order. Ticked when done.

- [x] Owner dashboard: show the store's wallet address with a copy button (and a "Fund this address" hint)
- [x] Host on the VPS so the bot and web run 24/7 (duckdns domain, HTTPS for passkeys) — files ready in deploy/, needs running on the VPS
- [x] Judge-ready README: problem, demo, how limits are enforced, proof links (add real users + demo video link when ready)
- [ ] Demo video (spend-cap hit, receipt refused, owner review, revoke)
- [ ] Hackathon entry: agent wallet + ERC-8004 id, PayTo, named users, X post
- [x] Optional: retire with a cNGN transaction hash (vendor paid onchain = absolute proof)
- [x] Real-use paid calls: every payout/retirement confirmed via Chainstack on buy (x402, USD₮)
- [x] Edit staff limits from the dashboard
- [x] Plain-language failure messages for owners
- [x] Small requests buy Textile's minimum swap
- [x] Change return: Telegram button opens a wallet hand-off (MiniPay / MetaMask / EIP-681 / QR) with the exact amount and address
- [x] Bills paid straight to the biller via AbaPay x402 (airtime, prepaid electricity); AbaPay's confirmation is the receipt
- [x] Telegram button menus with a confirm step (cash, airtime, light; owner float/report)
- [ ] Live test: one ₦100 airtime from the float

## Roadmap

- Cash out to a Nigerian bank account: staff turn cNGN into naira in their bank (Textile Ramp sell via Busha). Waiting on Textile Ramp support for Celo; today it runs on BNB Chain and Base only.
- More countries: the same flow for other local stablecoins as Textile adds corridors.
- More bills through AbaPay: data, cable TV, exam PINs.
