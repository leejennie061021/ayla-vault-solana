/**
 * Ayla — read-only scan of ALL program-owned VaultState accounts on Devnet.
 * No wallet, private keys, signing, writes or transactions.
 * Usage: node scripts/week12-layout-audit.mjs
 */
import { createHash } from 'node:crypto';
import bs58 from 'bs58';
import { Connection, PublicKey } from '@solana/web3.js';
import { assertDevnet } from '../src/chain.js';

const PROGRAM = new PublicKey('2BwR6nNXmBkfuzEc87uuoh62Rv1dNi58Nw4inVjbX4Wc');
const EXPECTED_NEW_SIZE = 218;
const discriminator = createHash('sha256').update('account:VaultState').digest().subarray(0, 8);
const url = process.env.DEVNET_RPC || 'https://api.devnet.solana.com';
const conn = new Connection(url, 'confirmed');
console.log('RPC:', url);
await assertDevnet(conn); // Verify network by genesis hash, even when using a custom RPC URL.
console.log('OK: Devnet genesis verified');
let accounts;
try {
  accounts = await conn.getProgramAccounts(PROGRAM, {
    commitment: 'confirmed',
    filters: [{ memcmp: { offset: 0, bytes: bs58.encode(discriminator) } }],
  });
} catch (e) {
  console.error('INCOMPLETE: RPC account enumeration failed:', e.message);
  console.error('Use an alternative *Devnet* RPC that supports getProgramAccounts; do not assume there are zero old VaultStates.');
  process.exit(2);
}
console.log('VAULTSTATES FOUND:', accounts.length);
let old = 0;
let bad = 0;
for (const { pubkey, account } of accounts) {
  const size = account.data.length;
  const kind = size === EXPECTED_NEW_SIZE ? 'NEW LAYOUT' : 'OLD / UNKNOWN LAYOUT';
  if (size !== EXPECTED_NEW_SIZE) old++;
  if (!account.owner.equals(PROGRAM)) bad++;
  const mint = size >= 72 ? new PublicKey(account.data.subarray(40, 72)).toBase58() : 'unavailable';
  console.log('-', pubkey.toBase58(), '| length', size, '|', kind, '| token mint:', mint);
}
console.log('OLD_OR_UNKNOWN_LAYOUT_COUNT:', old);
console.log('WRONG_OWNER_COUNT:', bad);
if (old > 0 || bad > 0) {
  console.error('STOP: do not upgrade this Program ID until these accounts are migrated or an alternative Program ID is planned.');
  process.exitCode = 1;
} else {
  console.log('PASS: no incompatible VaultState accounts found in this RPC response.');
}
console.log('READ ONLY: no transactions, no SOL spent, no secret key accessed.');
