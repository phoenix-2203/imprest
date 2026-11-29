# Deploying Imprest on a VPS

One Node process serves the API, the web app and the Telegram bot. Caddy (or nginx) puts HTTPS in front, which passkeys require.

## Steps

1. **Domain.** Point a DuckDNS name (e.g. `useimprest.duckdns.org`) at the VPS.
2. **Code.** `git clone https://github.com/phoenix-2203/imprest && cd imprest && npm install && npm run build -w web`
3. **Secrets.** Create `.env` from `.env.example` (`chmod 600 .env`). Set `PUBLIC_URL=https://useimprest.duckdns.org`.
4. **Agent session keys.** The agent's per-store keys live in `agent/secrets/`. A store set up on another machine keeps its key there: copy that folder over (`chmod 700`), or set the store up again on the VPS.
5. **buy (x402 checks).** `npm install -g @celo/buy@0.8.8`, then `buy setup --import --name imprest` with the buy wallet's key on stdin (never as an argument). If the server has no keychain, set `X402_CONFIRM=off` until it does.
6. **HTTPS.** Use `deploy/Caddyfile.example` (or the same reverse proxy you use for your other DuckDNS projects) to forward the domain to `127.0.0.1:8787`.
7. **Run.** `deploy/imprest.service` with systemd: `sudo systemctl enable --now imprest`, logs with `journalctl -u imprest -f`.

## Passkeys and domains

A passkey belongs to the domain it was created on. A store created at `localhost:8787` can't be unlocked at `https://useimprest.duckdns.org`. Create real stores on the final domain. The localhost test store keeps working locally.

## Telegram

Only one process may poll a bot. Stop the local `npm start -w agent` before starting the VPS service, or use a second bot for local testing.
