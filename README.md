# Ayla Vault

**Solana DeFi Vault · Anchor · Raydium CLMM · React · Phantom**

> University coursework project covering Weeks 8–14. The smart contract and web app run on **Solana Devnet** with test-only assets. Not audited or intended for Mainnet / real funds.

## Overview

Ayla Vault is a tokenized SPL vault built with **Anchor 0.31.1**. Users deposit TVA and receive proportional **SHARE** tokens, then burn SHARE to redeem their portion of the reserve. The vault administrator can interact with a **Raydium concentrated-liquidity (CLMM) pool** through on-chain CPI instructions; a dedicated `PositionGuard` PDA prevents the vault from being synchronized while its CLMM position is open.

**Week 14:** a React web app connects to Phantom or Solflare, reads live Devnet balances and PDA state, and signs deposit / withdrawal transactions. Administrative Raydium operations are run through the guarded Node.js scripts, **not** through the browser.

## Live Devnet configuration

| Item | Address |
| --- | --- |
| Vault program | [`2BwR6nNX…VjbX4Wc`](https://explorer.solana.com/address/2BwR6nNXmBkfuzEc87uuoh62Rv1dNi58Nw4inVjbX4Wc?cluster=devnet) |
| VaultState PDA | [`2fwHkVV1…ugvEbK`](https://explorer.solana.com/address/2fwHkVV1jbUGxDjLuujE1qVfzCLTexLmSELHEvugvEbK?cluster=devnet) |
| Token A (TVA) mint | [`8KNgYgD…h2NSWfm`](https://explorer.solana.com/address/8KNgYgDPj7daWYgys7uz8neextzKamNV6ydPsh2NSWfm?cluster=devnet) |
| Token B (TVB) mint | [`7R6eC8…B2CBh59`](https://explorer.solana.com/address/7R6eC8XnDyoGemLg6WcHpEKfBdFoUzKJwrwrHM2CBh59?cluster=devnet) |
| SHARE mint | [`6a5nhzx…pMteedM`](https://explorer.solana.com/address/6a5nhzxZoQshrxF1ATNG4wZstfuJcT63VAqxcpMteedM?cluster=devnet) |
| Raydium CLMM pool | [`AivggrW…SUpmyY5`](https://explorer.solana.com/address/AivggrWKWfWiatkts38JJyMxDZ8C7t7mHqGdbSUpmyY5?cluster=devnet) |
| PositionGuard PDA | [`HLUmXeg…8utB6XM1`](https://explorer.solana.com/address/HLUmXegSfWcBu1X2CK5wcB8wsNRBWdWUYKBE8utB6XM1?cluster=devnet) |

Public configuration for the app: [`app/public/config.json`](app/public/config.json). Always check that Phantom is set to **Devnet**.

## Coursework milestones

| Week | Feature | Evidence / status |
| --- | --- | --- |
| 08 | VaultState + UserCard PDAs | Local integration tests |
| 09 | SPL deposit + proportional SHARE mint | Local tests and Week 14 browser demonstration |
| 10 | SHARE burn + SPL withdrawal CPI | Local tests and Week 14 browser demonstration |
| 11 | Own TVA/TVB tokens, Raydium CLMM pool and initial liquidity | Devnet pool and wallet-owned test position |
| 12 | Raydium `swap_v2` CPI, min-output safeguards, `in_market`, `sync_vault` | [Confirmed atomic round trip](https://explorer.solana.com/tx/3ZurEkkkMYvYpBjdnVtBStYJ8Pvj9fGP6fJAVGJ8XYsj3KjuSMtyshDayKffsg5AhiUztXEb4r2wgHUXiRhR42id?cluster=devnet) |
| 13 | Vault-PDA-owned CLMM NFT, collect fees, decrease liquidity, close position | Confirmed Devnet lifecycle below |
| 14 | React Web MVP + Phantom wallet integration | Browser-tested deposit, SHARE mint, burn and withdrawal on Devnet |

## Run the web app

Requirements: **Node.js 20+**, npm, a modern browser and the Phantom or Solflare extension. On Windows, WSL Ubuntu with VS Code works well.

```bash
git clone https://github.com/leejennie061021/ayla-vault-solana.git
cd ayla-vault-solana/app
npm ci
npm run test:week14
npm run build
npm run dev
```

Open the local Vite URL printed in the terminal (normally `http://localhost:5173/`). Select **Devnet** and connect your wallet. You can inspect the Vault without connecting a wallet; signing transactions requires a wallet with Devnet SOL and the relevant TVA/SHARE balances. Create your UserCard if one does not exist.

**Deposit flow:** Connect wallet → Deposit → enter TVA amount → approve in Phantom → receive proportional SHARE. **Withdraw flow:** Select Withdraw → enter SHARE amount → approve in Phantom → burn SHARE and redeem the corresponding TVA. The share rate may change after strategy activity; a SHARE amount is not the same as a TVA amount.

Browser test performed: deposit **0.1 TVA** produced **0.100054 SHARE**; redeeming **0.1 SHARE** returned **0.099945 TVA**. Values reflect the tested Vault state, not a guaranteed exchange rate.

## Devnet transaction evidence

### Week 12 — Raydium swaps through Vault PDA

- [Atomic TVA → TVB → TVA + sync_vault transaction](https://explorer.solana.com/tx/3ZurEkkkMYvYpBjdnVtBStYJ8Pvj9fGP6fJAVGJ8XYsj3KjuSMtyshDayKffsg5AhiUztXEb4r2wgHUXiRhR42id?cluster=devnet)
- Machine-readable record: [`proof/week12-atomic-roundtrip-tx.json`](proof/week12-atomic-roundtrip-tx.json)

### Week 13 — CLMM lifecycle managed by the Vault

| Step | Confirmed Devnet transaction |
| --- | --- |
| Initialize PositionGuard | [View transaction](https://explorer.solana.com/tx/rnemap5cJ48tsqG8fpsP2di3mF7TgsYQn6GD1khFnSDEHSkjg2wuWYGs64D8nsg6DpaRN5ybh8a9bCcQtyMiX53?cluster=devnet) |
| Swap TVA → TVB | [View transaction](https://explorer.solana.com/tx/Go6NsshmE5xoju2TmBR3V7DNJcD661sxWvFTJrmymbtxs5HozNmN5gj22thmA1ZNaceLY2uS9MWws7mjcdYofwQ?cluster=devnet) |
| Open Vault-owned CLMM position | [View transaction](https://explorer.solana.com/tx/3SVUEfsbLfCfqExnfKnNCgVWRJWy9dcGQtUdvo6MVNuAEzDPcJWsEBR6bioDczNC1365PaBHsgFmeSq2QLAHuLQi?cluster=devnet) |
| Collect fees | [View transaction](https://explorer.solana.com/tx/d8udSXhro9gKZWEiXpnfhozQczPuinGb3HgWjGe6DoSJWw5f1bzL1yAX9WaQjQk2WGbqzGgSu6cVeGMqt2cgx3q?cluster=devnet) |
| Remove liquidity | [View transaction](https://explorer.solana.com/tx/4KYeShFD6bxw9HxBw8xgAGbpr1YqBhVRUBxo27MBto6CYAB33vTxE3MmpigT4QYaAi2mKGMMEvJBJR2sjhmZz1p1?cluster=devnet) |
| Close position NFT | [View transaction](https://explorer.solana.com/tx/4YgtyWzx9Fj5zdKKaCkpT5qJSJRacZurtJqEQrULXCFygeXozjSL7whveG5jH5egRUvsv4KrFfJEyDPbV9xALgou?cluster=devnet) |
| Swap TVB → TVA | [View transaction](https://explorer.solana.com/tx/5U9r22WXSMsYc9XKR4zJeqLM7gozPVYS5YMuPfiNw4QirTGpoT21H4mCwNyeKwjpwmY9NcPSvx3m8Ny1TzcHPxWo?cluster=devnet) |
| Sync vault | [View transaction](https://explorer.solana.com/tx/5HizGrpv5FAjop7mBJDoQ6hJZW7RhnDwfUrdZHjseKkKgQjoFbPiKTV7h91ty7d3nMhLqMqwRkrJK7YdwgTDA4Vc?cluster=devnet) |

Week 13 CLMM position NFT mint: `EkDQonuxXsMQwt7hiKCD2FxF3MPwkq1d5knNFDbPiRKw` (owned by the Vault PDA during the test, then closed). The restored Vault recorded **9.994504 TVA**, **0 TVB**, `in_market = false`, `PositionGuard.active = false` before the later browser deposit/withdraw tests.

Full evidence files: [`proof/week13-devnet-steps.json`](proof/week13-devnet-steps.json), [`proof/week13-devnet-position.json`](proof/week13-devnet-position.json), and [`proof/week13-local-integration.json`](proof/week13-local-integration.json).

## Project structure

```text
app/                        React web MVP (recommended UI entrypoint)
  src/                      UI, blockchain reads / wallet transactions
  public/config.json        Public Devnet addresses
  tests/                    Frontend configuration tests
programs/simple_vault/      Anchor Rust program
target/idl/simple_vault.json  Generated instruction/account interface
scripts/                    Raydium pool, swap, CLMM lifecycle and test helpers
tests/                      Vault and SPL Token tests
proof/                      Public testnet transaction evidence
docs/                       Coursework notes (some archived material)
```

## Development and security notes

- The app's Raydium strategy section is **read-only**. Open/collect/decrease/close actions are exercised with the guarded WSL scripts and should not be repeated blindly on an existing position.
- Vault `in_market` locks user operations during strategy activity. `PositionGuard` tracks the active CLMM NFT and blocks synchronization until a position is closed.
- Do **not** commit wallet keypairs, seed phrases, environment secrets, compiled binaries, `node_modules`, or local backups. Public addresses and Devnet transaction signatures are safe to share.
- Dependency audits still need attention before any production deployment. This is a **coursework Devnet project**, not a security-audited DeFi product.
- The `offline/` preview is an old demo and is intentionally excluded from this repository. The current real web app lives in `app/`.

---

*Ayla Vault — Solana / Anchor / Raydium CLMM coursework, Weeks 8–14.*
