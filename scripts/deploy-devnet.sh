#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ $# -ne 1 || ! -f "$1" ]]; then
  echo 'Использование: bash scripts/deploy-devnet.sh /абсолютный/путь/к/test-wallet.json' >&2
  exit 2
fi
wallet="$1"
rpc=https://api.devnet.solana.com
program_key=target/deploy/simple_vault-keypair.json

for command in anchor solana solana-keygen cargo; do
  command -v "$command" >/dev/null || { echo "Нужна команда $command" >&2; exit 2; }
done
umask 077
mkdir -p target/deploy
if [[ ! -e "$program_key" ]]; then
  solana-keygen new --no-bip39-passphrase --silent --outfile "$program_key" >/dev/null
fi
anchor keys sync
cargo build-sbf --tools-version v1.48 --manifest-path programs/simple_vault/Cargo.toml --sbf-out-dir target/deploy
size=$(wc -c < target/deploy/simple_vault.so)
program_id=$(solana-keygen pubkey "$program_key")
echo "Program ID: $program_id"
solana --url "$rpc" --keypair "$wallet" balance
solana --url "$rpc" rent "$((size + 45))"
solana --url "$rpc" --keypair "$wallet" program deploy --use-rpc --max-len "$size" \
  --program-id "$program_key" target/deploy/simple_vault.so
solana --url "$rpc" program show "$program_id"
echo "Скопируйте Program ID в настройки Ayla Vault."
