import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from '@solana/web3.js';
import { createAssociatedTokenAccountIdempotentInstruction, createMintToCheckedInstruction, getAssociatedTokenAddressSync, getAccount } from '@solana/spl-token';
import {
  connection, confirmHttp, createUserCardIx, getAsset, initVaultIxs, liveBalances, makeDemoMint, paymentIxs,
  profileIx, readMemberCard, readProfile, readReceipt, summarizeTransaction, vaultIxs, vaultAddresses,
} from '../src/chain.js';

const endpoint = process.env.CHAIN_RPC ?? 'http://127.0.0.1:18999';
if (!['127.0.0.1', 'localhost'].includes(new URL(endpoint).hostname)) {
  throw new Error('Этот тест запускается на локальном Solana validator.');
}
const conn = connection(endpoint);
const rust = await readFile(new URL('../programs/simple_vault/src/lib.rs', import.meta.url), 'utf8');
const program = new PublicKey(rust.match(/declare_id!\("([^"]+)"\)/)[1]);
const payer = Keypair.generate();
const recipient = Keypair.generate().publicKey;
const unit = 1_000_000n;
const sol = 1_000_000_000;

const account = await conn.getAccountInfo(program);
assert.equal(account?.executable, true, 'Укажите правильный Program ID в solana-test-validator.');
const airdrop = await conn.requestAirdrop(payer.publicKey, 3 * sol);
await confirmHttp(conn, airdrop, (await conn.getLatestBlockhash()).lastValidBlockHeight);

async function send(instructions, ...signers) {
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash();
  const transaction = new Transaction({
    feePayer: payer.publicKey, blockhash, lastValidBlockHeight,
  }).add(...instructions);
  transaction.sign(payer, ...signers);
  const signature = await conn.sendRawTransaction(transaction.serialize());
  return confirmHttp(conn, signature, lastValidBlockHeight);
}

const { mint, tokenProgram, instructions } = await makeDemoMint(conn, payer.publicKey);
const m = mint.publicKey;
await send(instructions, mint);
const asset = await getAsset(conn, m);
assert.equal(asset.symbol, 'tKZT');
assert.equal(asset.decimals, 6);
await send([SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: recipient, lamports: 1_000_000 })]);
await send([profileIx(program, payer.publicKey, 'Раули')]);
await send([profileIx(program, payer.publicKey)]);
assert.equal((await readProfile(conn, program, payer.publicKey)).counter, 1n);
await send(initVaultIxs(program, payer.publicKey, m, tokenProgram));
await send([createUserCardIx(program, payer.publicKey, m)]);
await assert.rejects(() => send([createUserCardIx(program, payer.publicKey, m)]));
const deposit = await send(vaultIxs(program, payer.publicKey, m, tokenProgram, 'deposit', 10n * unit));
assert.ok((await summarizeTransaction(conn, deposit)).inner.length >= 2);

async function balances() {
  const a = await liveBalances(conn, payer.publicKey, program, m);
  return [a.wallet, a.reserve, a.shares, a.supply];
}
assert.deepEqual(await balances(), [10n, 10n, 10n, 10n].map(n => n * unit));

await assert.rejects(() => send(vaultIxs(program, payer.publicKey, m, tokenProgram, 'deposit', 0n)),
  /custom program error: 0x1770|Amount must be positive/);
await assert.rejects(() => send(vaultIxs(program, payer.publicKey, m, tokenProgram, 'withdraw', 11n * unit)),
  /custom program error: 0x1771|Insufficient shares/);
assert.deepEqual(await balances(), [10n, 10n, 10n, 10n].map(n => n * unit));

await send(vaultIxs(program, payer.publicKey, m, tokenProgram, 'withdraw', 4n * unit));
assert.deepEqual(await balances(), [14n, 6n, 6n, 6n].map(n => n * unit));

assert.equal((await readMemberCard(conn, program, payer.publicKey, m)).shares, 6n * unit);

const pay = paymentIxs(program, payer.publicKey, recipient, m, tokenProgram, unit, 'INV-001', 11n);
const payment = await send(pay.instructions);
const receipt = await readReceipt(conn, program, pay.receipt);
assert.equal(receipt.amount, unit);
assert.equal(receipt.reference, 'INV-001');
assert.equal(receipt.recipient, String(recipient));
assert.ok((await summarizeTransaction(conn, payment)).inner.some(ix => ix.program === 'spl-memo'));
assert.deepEqual(await balances(), [13n, 6n, 6n, 6n].map(n => n * unit));
assert.equal((await liveBalances(conn, recipient, program, m)).wallet, unit);
const stable = await makeDemoMint(conn, payer.publicKey, {
  legacy: true, freezeAuthority: payer.publicKey, amount: 3n,
});
await send(stable.instructions, stable.mint);
await assert.rejects(
  () => send(initVaultIxs(program, payer.publicKey, stable.mint.publicKey, stable.tokenProgram)),
  /custom program error: 0x1776|Unsupported mint/,
);
const stablePayment = paymentIxs(program, payer.publicKey, recipient, stable.mint.publicKey,
  stable.tokenProgram, unit, 'INV-USDC', 71n);
await send(stablePayment.instructions);
const stableReceipt = await readReceipt(conn, program, stablePayment.receipt);
assert.equal(stableReceipt.mint, String(stable.mint.publicKey));
assert.equal(stableReceipt.amount, unit);
assert.equal((await liveBalances(conn, recipient, null, stable.mint.publicKey)).wallet, unit);
// Second independent wallet within the same vault; each has its own PDA and shares.
const userB = Keypair.generate();
await send([SystemProgram.transfer({fromPubkey:payer.publicKey, toPubkey:userB.publicKey, lamports:200_000_000})]);
const ataB = getAssociatedTokenAddressSync(m, userB.publicKey, false, tokenProgram);
await send([
  createAssociatedTokenAccountIdempotentInstruction(payer.publicKey, ataB, userB.publicKey, m, tokenProgram),
  createMintToCheckedInstruction(m, ataB, payer.publicKey, 5n * unit, 6, [], tokenProgram),
]);
await send([createUserCardIx(program, userB.publicKey, m)], userB);
await send(vaultIxs(program, userB.publicKey, m, tokenProgram, 'deposit', 5n * unit), userB);
const cardA = await readMemberCard(conn, program, payer.publicKey, m);
const cardB = await readMemberCard(conn, program, userB.publicKey, m);
assert.notEqual(String(cardA.address), String(cardB.address));
assert.equal(cardA.shares, 6n * unit);
assert.equal(cardB.shares, 5n * unit);
assert.equal((await liveBalances(conn, userB.publicKey, program, m)).shares, 5n * unit);
console.log('OK: two independent UserCard PDAs, separate deposits and shares.');
console.log('OK: SOL, Token-2022 metadata, профиль, counter, vault 20 → 10 → 14, защитные ограничения, Memo и платежи Token-2022 / классический SPL.');

// Week 12 Step 1: Admin registers the second mint and a PDA-owned token account.
const pair = await makeDemoMint(conn, payer.publicKey, {
  name: 'Ayla Token B', symbol: 'TVB', amount: 50n, legacy: true,
});
await send(pair.instructions, pair.mint);
const vaultState = vaultAddresses(program, m).state;
const [pairReserve] = PublicKey.findProgramAddressSync(
  [Buffer.from('vault_tokens_b'), m.toBuffer()], program,
);
const addPairDiscriminator = createHash('sha256').update('global:add_pair_token').digest().subarray(0, 8);
function addPairIx(admin) {
  return new TransactionInstruction({
    programId: program, data: addPairDiscriminator,
    keys: [
      { pubkey: vaultState, isSigner: false, isWritable: true },
      { pubkey: pairReserve, isSigner: false, isWritable: true },
      { pubkey: pair.mint.publicKey, isSigner: false, isWritable: false },
      { pubkey: admin, isSigner: true, isWritable: true },
      { pubkey: pair.tokenProgram, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
  });
}
await assert.rejects(() => send([addPairIx(userB.publicKey)], userB),
  'Non-admin must not configure Token B');
await send([addPairIx(payer.publicKey)]);
const pairAccount = await getAccount(conn, pairReserve, 'confirmed', pair.tokenProgram);
assert.equal(pairAccount.owner.toBase58(), vaultState.toBase58());
assert.equal(pairAccount.mint.toBase58(), pair.mint.publicKey.toBase58());
await assert.rejects(() => send([addPairIx(payer.publicKey)]),
  'Second Token B registration must fail');
console.log('OK: Week12 step1 Token B configured, authority=Vault PDA, non-admin and duplicate rejected.');
