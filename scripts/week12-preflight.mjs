/**
 * Ayla Vault — Week 12 Devnet preflight (READ ONLY).
 * Usage from project root: node scripts/week12-preflight.mjs
 * Requires only existing project dependencies. No keypair, wallet, signing, or transactions.
 * IMPORTANT: This cannot certify the on-chain program was upgraded to match local binary.
 */
import { readFile, stat } from 'node:fs/promises';
import { Connection, PublicKey } from '@solana/web3.js';
import { getMint, TOKEN_PROGRAM_ID } from '@solana/spl-token';
import { assertDevnet } from '../src/chain.js';
import { getClmmPool } from '../src/raydium.js';

const PROGRAM_ID = new PublicKey('2BwR6nNXmBkfuzEc87uuoh62Rv1dNi58Nw4inVjbX4Wc');
const POOL_ID = new PublicKey('AivggrWKWfWiatkts38JJyMxDZ8C7t7mHqGdbSUpmyY5');
const RAYDIUM_CLMM = new PublicKey('DRayAUgENGQBKVaX8owNhgzkEDyoHTGVEGHVJT1E9pfH');
const TVA = new PublicKey('8KNgYgDPj7daWYgys7uz8neextzKamNV6ydPsh2NSWfm');
const TVB = new PublicKey('7R6eC8XnDyoGemLg6WcHpEKfBdFoUzKJwrwrHM2CBh59');
const NEW_VAULT_BYTES = 218; // discriminator + 6 pubkeys + 2 u64 + bool + bump
const RPC_URL = process.env.DEVNET_RPC || 'https://api.devnet.solana.com';
const conn = new Connection(RPC_URL, 'confirmed');
const failures = [];
const warnings = [];
const check = (ok, label) => {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}`);
  if (!ok) failures.push(label);
};
const viewKey = (b, offset) => new PublicKey(b.subarray(offset, offset + 32)).toBase58();

console.log('\n=== AYLA VAULT / WEEK 12 / DEVNET PREFLIGHT (READ ONLY) ===');
console.log('RPC:', RPC_URL);
await assertDevnet(conn); // Must not access mainnet accidentally.
console.log('OK   Genesis hash corresponds to Devnet');

const idl = JSON.parse(await readFile('target/idl/simple_vault.json', 'utf8'));
check(idl.address === PROGRAM_ID.toBase58(), 'Local IDL Program ID equals expected Devnet address');
const swap = (idl.instructions || []).find(i => i.name === 'swap_from_vault');
check(Boolean(swap), 'Local IDL contains swap_from_vault');
check(Boolean(swap && swap.accounts.length === 19), 'Swap IDL has 19 declared accounts (including optional accounts)');
let soSize = null;
try {
  soSize = (await stat('target/deploy/simple_vault.so')).size;
  console.log('INFO Local .so size:', soSize, 'bytes');
} catch {
  warnings.push('Local target/deploy/simple_vault.so not found');
}

const [programAccount, poolAccount, mintAInfo, mintBInfo] = await Promise.all([
  conn.getAccountInfo(PROGRAM_ID, 'confirmed'),
  conn.getAccountInfo(POOL_ID, 'confirmed'),
  conn.getAccountInfo(TVA, 'confirmed'),
  conn.getAccountInfo(TVB, 'confirmed'),
]);
check(Boolean(programAccount?.executable), 'Devnet program is present and executable');
check(Boolean(poolAccount && poolAccount.owner.equals(RAYDIUM_CLMM)), 'Pool owned by Raydium Devnet CLMM program');
check(Boolean(mintAInfo && mintAInfo.owner.equals(TOKEN_PROGRAM_ID)), 'TVA mint is a classic SPL Token mint');
check(Boolean(mintBInfo && mintBInfo.owner.equals(TOKEN_PROGRAM_ID)), 'TVB mint is a classic SPL Token mint');
if (mintAInfo && mintBInfo) {
  const [a, b] = await Promise.all([getMint(conn, TVA), getMint(conn, TVB)]);
  check(a.decimals === 6 && b.decimals === 6, 'Both tokens use 6 decimals');
}

if (poolAccount) {
  const pool = await getClmmPool(conn, POOL_ID);
  console.log('INFO Pool:', POOL_ID.toBase58());
  console.log('INFO Pool mints:', pool.mintA, '/', pool.mintB);
  console.log('INFO Pool tick spacing:', pool.tickSpacing);
  console.log('INFO Pool liquidity:', pool.liquidity);
  check([pool.mintA, pool.mintB].sort().join('/') ===
    [TVA.toBase58(), TVB.toBase58()].sort().join('/'), 'Pool holds exactly the TVA/TVB pair');
  check(Number(pool.tickSpacing) === 60, 'Pool tick spacing is 60');
  check(BigInt(pool.liquidity) > 0n, 'Pool has non-zero liquidity');
}

const [vault] = PublicKey.findProgramAddressSync([Buffer.from('vault'), TVA.toBuffer()], PROGRAM_ID);
console.log('INFO Fresh TVA vault PDA:', vault.toBase58());
const vaultAccount = await conn.getAccountInfo(vault, 'confirmed');
if (!vaultAccount) {
  console.log('INFO No TVA VaultState yet on Devnet: this is normal BEFORE creating a new vault');
} else {
  check(vaultAccount.owner.equals(PROGRAM_ID), 'Existing TVA VaultState has correct owner');
  check(vaultAccount.data.length === NEW_VAULT_BYTES,
    `Existing TVA VaultState uses new ${NEW_VAULT_BYTES}-byte format (actual ${vaultAccount.data.length})`);
  if (vaultAccount.data.length === NEW_VAULT_BYTES) {
    console.log('INFO Vault admin:', viewKey(vaultAccount.data, 8));
    console.log('INFO Vault Token A mint:', viewKey(vaultAccount.data, 40));
    console.log('INFO Vault Token B mint:', viewKey(vaultAccount.data, 152));
    console.log('INFO in_market:', Boolean(vaultAccount.data[216]));
    check(viewKey(vaultAccount.data, 40) === TVA.toBase58(), 'Vault points at TVA');
    const pair = viewKey(vaultAccount.data, 152);
    if (pair === '11111111111111111111111111111111') {
      console.log('INFO Token B has not been added yet');
    } else {
      check(pair === TVB.toBase58(), 'Vault Token B points at TVB');
    }
  }
}

// Not possible to establish binary equality by checking local IDL or just program.executable.
// Never present readiness-for-swap solely from this read-only script.
warnings.push('This check cannot prove the deployed program contains the latest swap_from_vault code');
warnings.push('Do not upgrade before reviewing existing VaultState layout compatibility and running a real CPI simulation');
console.log('\n--- REPORT ---');
console.log('Failures:', failures.length, 'Warnings:', warnings.length);
for (const warning of warnings) console.log('NOTE', warning);
console.log('PROGRAM:', `https://explorer.solana.com/address/${PROGRAM_ID}?cluster=devnet`);
console.log('POOL:', `https://explorer.solana.com/address/${POOL_ID}?cluster=devnet`);
console.log('READ ONLY — No transactions sent, no SOL spent, no private key read.');
if (failures.length) process.exitCode = 1;
