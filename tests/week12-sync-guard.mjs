/**
 * Ayla Vault, Week 12: local ONLY, negative integration test for sync_vault.
 * Requires: solana-test-validator --reset --rpc-port 18999 --bpf-program <program-id> target/deploy/simple_vault.so
 * Does NOT read wallets, sign with real wallet, or access Devnet. Uses ephemeral Keypairs.
 * Positive recovery test MUST run after a genuine Raydium swap; it is NOT covered here.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Buffer } from 'node:buffer';
import { Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from '@solana/web3.js';
import { TOKEN_PROGRAM_ID, getAccount } from '@solana/spl-token';
import { connection, confirmHttp, makeDemoMint, initVaultIxs, vaultAddresses } from '../src/chain.js';

const rpc = process.env.CHAIN_RPC || 'http://127.0.0.1:18999';
const { hostname } = new URL(rpc);
if (!['localhost', '127.0.0.1'].includes(hostname)) {
  throw new Error('STOP: This test must only run against a local validator, never Devnet.');
}
const conn = connection(rpc);
const source = await readFile(new URL('../programs/simple_vault/src/lib.rs', import.meta.url), 'utf8');
const id = source.match(/declare_id!\("([^\"]+)"\)/)?.[1];
if (!id) throw new Error('declare_id! was not found in lib.rs');
const program = new PublicKey(id);
const idl = JSON.parse(await readFile(new URL('../target/idl/simple_vault.json', import.meta.url), 'utf8'));
for (const name of ['sync_vault', 'swap_from_vault', 'add_pair_token']) {
  assert.ok(idl.instructions.some(x => x.name === name), `Missing IDL instruction: ${name}`);
}
const syncError = idl.errors?.find(e => /not.?in.?market/i.test(e.name) || /synchroniz/i.test(e.msg || ''));
if (!syncError) throw new Error('NotInMarket error missing from latest IDL. Regenerate: anchor idl build --out ...');
const syncErrorHex = `0x${Number(syncError.code).toString(16)}`;
const payer = Keypair.generate();
const outsider = Keypair.generate();
const sol = 1_000_000_000;

const onchain = await conn.getAccountInfo(program);
assert.equal(onchain?.executable, true, 'Local validator has no executable Ayla program. Restart with latest .so');
const airdrop = await conn.requestAirdrop(payer.publicKey, 3 * sol);
await confirmHttp(conn, airdrop, (await conn.getLatestBlockhash()).lastValidBlockHeight);

async function send(instructions, ...signers) {
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash();
  const tx = new Transaction({ feePayer: payer.publicKey, blockhash, lastValidBlockHeight }).add(...instructions);
  tx.sign(payer, ...signers);
  const sig = await conn.sendRawTransaction(tx.serialize());
  return confirmHttp(conn, sig, lastValidBlockHeight);
}
const toMeta = (pubkey, isWritable = false, isSigner = false) => ({ pubkey, isWritable, isSigner });
const discriminator = name => createHash('sha256').update(`global:${name}`).digest().subarray(0, 8);

// Two fresh classic SPL test mints, because SyncVault currently has one shared asset_program.
const a = await makeDemoMint(conn, payer.publicKey, { name: 'Local Sync A', symbol: 'SYA', amount: 20n, legacy: true });
const b = await makeDemoMint(conn, payer.publicKey, { name: 'Local Sync B', symbol: 'SYB', amount: 20n, legacy: true });
await send(a.instructions, a.mint);
await send(b.instructions, b.mint);
const { state, reserve } = vaultAddresses(program, a.mint.publicKey);
const [reserveB] = PublicKey.findProgramAddressSync([Buffer.from('vault_tokens_b'), a.mint.publicKey.toBuffer()], program);
await send(initVaultIxs(program, payer.publicKey, a.mint.publicKey, TOKEN_PROGRAM_ID));
const addPairIx = new TransactionInstruction({
  programId: program, data: discriminator('add_pair_token'), keys: [
    toMeta(state, true), toMeta(reserveB, true), toMeta(b.mint.publicKey),
    toMeta(payer.publicKey, true, true), toMeta(TOKEN_PROGRAM_ID), toMeta(SystemProgram.programId),
  ],
});
await send([addPairIx]);
const reserveBAccount = await getAccount(conn, reserveB, 'confirmed', TOKEN_PROGRAM_ID);
assert.equal(reserveBAccount.owner.toString(), state.toString());
assert.equal(reserveBAccount.amount, 0n);

function syncIx(admin) {
  return new TransactionInstruction({
    programId: program, data: discriminator('sync_vault'), keys: [
      toMeta(state, true), toMeta(reserve), toMeta(reserveB),
      toMeta(a.mint.publicKey), toMeta(b.mint.publicKey),
      toMeta(admin, false, true), toMeta(TOKEN_PROGRAM_ID),
    ],
  });
}
const vaultBefore = (await conn.getAccountInfo(state)).data;

// First check: even the REAL administrator cannot call sync_vault before a swap enters market.
let expectedErrorSeen = false;
try {
  await send([syncIx(payer.publicKey)]);
} catch (err) {
  const message = String(err?.message || err);
  if (!message.includes(syncErrorHex) && !/NotInMarket|Cannot synchronize unless Vault is in market/i.test(message)) {
    throw new Error(`Unexpected sync error (wanted ${syncErrorHex} / NotInMarket): ${message}`);
  }
  expectedErrorSeen = true;
}
assert.ok(expectedErrorSeen, 'sync_vault should NOT succeed while in_market=false');
assert.deepEqual((await conn.getAccountInfo(state)).data, vaultBefore, 'Failed sync must not change VaultState');
console.log('OK: sync_vault rejects when in_market=false; VaultState was not modified.');

// Second check: passing a different signer must never allow an outsider to synchronize.
await send([SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: outsider.publicKey, lamports: 1_000_000 })]);
await assert.rejects(() => send([syncIx(outsider.publicKey)], outsider),
  'Non-admin was allowed to call sync_vault');
assert.deepEqual((await conn.getAccountInfo(state)).data, vaultBefore, 'Unauthorized sync must not change VaultState');
console.log('OK: non-admin sync rejected; VaultState unchanged.');
console.log('LOCAL NEGATIVE TESTS PASSED. Real Raydium swap and successful recovery remain untested.');
