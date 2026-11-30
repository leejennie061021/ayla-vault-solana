import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Keypair } from '@solana/web3.js';
import { TOKEN_2022_PROGRAM_ID } from '@solana/spl-token';
import { formatUnits, units, U64_MAX } from '../src/amounts.js';
import { DISCRIMINATORS } from '../src/discriminators.js';
import { paymentIxs, receiptAddress, vaultAddresses, vaultIxs } from '../src/chain.js';

test('amounts stay exact through the entire u64 range', () => {
  assert.equal(units('10,5'), 10_500_000n);
  assert.equal(units('18446744073709.551615'), U64_MAX);
  assert.equal(formatUnits(U64_MAX), '18446744073709.551615');
  for (const invalid of ['0', '-1', '1.', '1e3', '10,0000011', '18446744073709.551616']) {
    assert.throws(() => units(invalid));
  }
});

test('anchor discriminators and account bytes match the instruction types', () => {
  for (const [name, discriminator] of Object.entries(DISCRIMINATORS)) {
    const prefix = /^\p{Lu}/u.test(name) ? 'account' : 'global';
    assert.deepEqual([...createHash('sha256').update(prefix + ':' + name).digest().subarray(0, 8)], discriminator);
  }
  const [program, wallet, mint] = Array.from({ length: 3 }, () => Keypair.generate().publicKey);
  const ix = vaultIxs(program, wallet, mint, TOKEN_2022_PROGRAM_ID, 'deposit', 10_000_000n).at(-1);
  const vault = vaultAddresses(program, mint);
  assert.ok(ix.keys[0].pubkey.equals(vault.state));
  assert.ok(ix.keys[2].pubkey.equals(vault.shares));
  assert.ok(ix.keys[6].isSigner);
  assert.equal(ix.data.readBigUInt64LE(8), 10_000_000n);
});

test('payment references and receipt PDA use UTF-8 and a u64 nonce', () => {
  const [program, payer, recipient, mint] = Array.from({ length: 4 }, () => Keypair.generate().publicKey);
  const payment = paymentIxs(program, payer, recipient, mint, TOKEN_2022_PROGRAM_ID, 1_000_000n, 'СЧ-01', 17n);
  assert.ok(payment.receipt.equals(receiptAddress(program, payer, 17n)));
  assert.ok(!payment.receipt.equals(receiptAddress(program, payer, 18n)));
  assert.equal(payment.instructions[2].data.readBigUInt64LE(8), 17n);
  assert.equal(payment.instructions[2].data.readBigUInt64LE(16), 1_000_000n);
  assert.equal(payment.instructions[2].data.subarray(28).toString('utf8'), 'СЧ-01');
  assert.throws(() => paymentIxs(program, payer, payer, mint, TOKEN_2022_PROGRAM_ID, 1n, '01', 1n));
});
