# Ayla Vault — Week 14 React Web MVP

**Real Solana Devnet configuration is already included.** This is the user's actual Week 13 Stage C contract, not a new deployment. No private keys are packaged.

## Run on Windows + WSL (Ubuntu, VS Code)

```bash
cd ~/projects/ayla-vault/app
npm ci
npm run dev
```

Open the `Local` address printed by Vite (usually `http://localhost:5173`). Phantom should be installed in that same browser. You can also use `npm run build` and `npm run preview` to verify production output.

## What works

- Real on-chain Devnet viewing, with Program ID, TVA mint and Raydium pool preconfigured.
- Phantom / Solflare wallet connect; balances of TVA, SHARE, Vault TVA / TVB.
- VaultState `in_market`, PositionGuard `active`, recorded total tokens and live balances.
- Create UserCard PDA, deposit TVA into Vault, burn SHARE and withdraw proportional TVA **with wallet signature**.
- Raydium pool inspector, public Week 12/13 Explorer proof links, transaction inspector, profile and payments.
- Separate visual demo mode — never represented as a real transaction.

## Important

The Vault is live on **Devnet**, an educational network: tokens have no monetary value. Phantom must use Devnet and own the relevant test assets for deposits. Deposit and withdraw are disabled while the Vault is in the market or the user's wallet/UserCard isn't connected. SHARE withdrawal means *burning shares*, not choosing an exact token withdrawal amount.

Administrative Raydium swap/open/collect/decrease/close functionality has been successfully exercised through the protected WSL scripts, **not** via browser admin buttons. The live strategy screen is deliberately read-only and visibly labelled, to avoid sending incomplete market transactions.

An `npm ci` and production `npm run build` check are required on the user's WSL before final submission; this packaging environment did not complete dependency installation.

## File guide

- `src/chain.js` — real Devnet account readers, PDA derivation and transactions.
- `src/main.jsx` — React UI, wallet connection, forms and live strategy cards.
- `src/discriminators.js` — derived from the actual current Stage C IDL.
- `public/config.json` — public, preconfigured addresses; never put a secret key here.
- `tests/week14-config.test.mjs` — Node built-in static integrity checks.

Devnet public Program ID: `2BwR6nNXmBkfuzEc87uuoh62Rv1dNi58Nw4inVjbX4Wc`.
