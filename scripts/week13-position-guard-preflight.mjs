/**
 * Ayla Week 13: READ-ONLY position guard preflight. No private keys used.
 * Run from the project root. Works before or after deploying the Stage-A code.
 */
import { createHash } from 'node:crypto';
import { PublicKey } from '@solana/web3.js';
import { assertDevnet, connection } from '../src/chain.js';

const address = (s) => new PublicKey(s);
const PROGRAM = address('2BwR6nNXmBkfuzEc87uuoh62Rv1dNi58Nw4inVjbX4Wc');
const VAULT = address('2fwHkVV1jbUGxDjLuujE1qVfzCLTexLmSELHEvugvEbK');
const POOL = address('AivggrWKWfWiatkts38JJyMxDZ8C7t7mHqGdbSUpmyY5');
const RESERVE_A = address('Auz5zfXErfm8szCfqY2vut5Vn7AwSMPvY459BfhFWZAL');
const RESERVE_B = address('9t3bn5SjwTSNx77dhyot4ziHto6AeLAZCToBJNW6vbff');
const [GUARD, bump] = PublicKey.findProgramAddressSync(
  [Buffer.from('position_guard'), VAULT.toBuffer()], PROGRAM,
);
const conn = connection(process.env.DEVNET_RPC);
await assertDevnet(conn);
const [vault, guard, reserveA, reserveB] = await conn.getMultipleAccountsInfo([VAULT, GUARD, RESERVE_A, RESERVE_B]);
const ensure = (condition, message) => { if (!condition) throw new Error('STOP: ' + message); };
const pubAt = (data, offset) => new PublicKey(data.subarray(offset, offset + 32));
const disc = createHash('sha256').update('account:PositionGuard').digest().subarray(0,8);
ensure(vault?.owner.equals(PROGRAM) && vault.data.length >= 218, 'VaultState missing or unexpectedly changed');
ensure(reserveA && reserveB, 'Vault reserves missing');
console.log('\n=== AYLA / WEEK13 / READ-ONLY GUARD PREFLIGHT ===');
console.log('Program:', PROGRAM.toBase58());
console.log('Vault:', VAULT.toBase58());
console.log('PositionGuard PDA:', GUARD.toBase58(), '(bump:', bump + ')');
console.log('Current Vault in_market:', vault.data[216] === 1);
console.log('Current total_tokens raw:', vault.data.readBigUInt64LE(136).toString());
console.log('Reserve A raw:', reserveA.data.readBigUInt64LE(64).toString());
console.log('Reserve B raw:', reserveB.data.readBigUInt64LE(64).toString());
if (!guard) {
  console.log('PositionGuard: NOT CREATED — normal before Stage-A deployment/initialization.');
} else {
  ensure(guard.owner.equals(PROGRAM), 'Guard owner mismatch');
  ensure(guard.data.length === 138, `Guard length mismatch: ${guard.data.length}`);
  ensure(guard.data.subarray(0, 8).equals(disc), 'PositionGuard discriminator mismatch');
  ensure(pubAt(guard.data, 8).equals(VAULT), 'PositionGuard vault mismatch');
  ensure(pubAt(guard.data, 40).equals(POOL), 'PositionGuard pool mismatch');
  ensure(guard.data[137] === bump, 'PositionGuard bump mismatch');
  console.log('PositionGuard: EXISTS');
  console.log('NFT mint:', pubAt(guard.data, 72).toBase58());
  console.log('Personal position:', pubAt(guard.data, 104).toBase58());
  console.log('Position active:', Boolean(guard.data[136]));
}
console.log('READ ONLY: no transactions, no SOL spent, no private key accessed.');
