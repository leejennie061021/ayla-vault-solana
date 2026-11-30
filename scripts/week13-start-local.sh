#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ ! -s proof/week13-local-manifest.json ]]; then
  echo 'STOP: first run node scripts/week13-prepare-local.mjs'; exit 1
fi
if [[ ! -s target/deploy/simple_vault.so ]]; then
  echo 'STOP: first run anchor build'; exit 1
fi
if [[ ! -f target/deploy/simple_vault-keypair.json ]]; then
  echo 'STOP: missing local program public keypair file'; exit 1
fi
EXPECTED='2BwR6nNXmBkfuzEc87uuoh62Rv1dNi58Nw4inVjbX4Wc'
GOT=$(solana-keygen pubkey target/deploy/simple_vault-keypair.json)
[[ "$GOT" == "$EXPECTED" ]] || { echo "STOP wrong program ID: $GOT"; exit 1; }
mapfile -t TO_CLONE < <(node -e 'for (const x of require("./proof/week13-local-manifest.json").clone) console.log(x)')
command=(solana-test-validator --reset --rpc-port 18999 --url https://api.devnet.solana.com
 --bpf-program "$EXPECTED" target/deploy/simple_vault.so
 --clone-upgradeable-program DRayAUgENGQBKVaX8owNhgzkEDyoHTGVEGHVJT1E9pfH
 --clone-upgradeable-program metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s)
for address in "${TO_CLONE[@]}"; do command+=(--clone "$address"); done
printf 'LOCAL validator only; %s cloned accounts; the Devnet accounts are READ ONLY.\n' "${#TO_CLONE[@]}"
printf 'Stop the old validator with Ctrl+C before running this script.\n'
printf 'Launching at 127.0.0.1:18999...\n'
exec "${command[@]}"
