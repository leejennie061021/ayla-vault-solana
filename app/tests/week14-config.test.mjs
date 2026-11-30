import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const here = resolve(import.meta.dirname, '..');
const config = JSON.parse(readFileSync(resolve(here, 'public/config.json'), 'utf8'));
const idl = JSON.parse(readFileSync(resolve(here, '../target/idl/simple_vault.json'), 'utf8'));
const disc = readFileSync(resolve(here, 'src/discriminators.js'), 'utf8');
const chain = readFileSync(resolve(here, 'src/chain.js'), 'utf8');
const main = readFileSync(resolve(here, 'src/main.jsx'), 'utf8');

test('real Devnet addresses configured', () => {
  assert.equal(config.programId, idl.address);
  assert.equal(config.demoMint, '8KNgYgDPj7daWYgys7uz8neextzKamNV6ydPsh2NSWfm');
  assert.equal(config.raydiumPool, 'AivggrWKWfWiatkts38JJyMxDZ8C7t7mHqGdbSUpmyY5');
});

test('real IDL has the Week 8-13 instruction set', () => {
  const names = new Set(idl.instructions.map(i => i.name));
  for (const name of ['deposit', 'withdraw','create_user_card','swap_from_vault', 'sync_vault', 'open_clmm_position', 'collect_clmm_fees','decrease_clmm_position','close_clmm_position'])
    assert(names.has(name), `Missing ${name}`);
});

test('binary format and guard are actually handled by frontend', () => {
  assert(disc.includes('PositionGuard'));
  assert(chain.includes('decodeVaultState'));
  assert(chain.includes('decodePositionGuard'));
  assert(chain.includes('inMarket: b[216] !== 0'));
  assert(chain.includes('active: b[136] !== 0'));
  assert(main.includes('current?.inMarket'));
  assert(main.includes('current?.guardActive'));
  assert(main.includes('sendInstructions(conn, signerWallet, vaultIxs('));
});

test('no private keys bundled in public config', () => {
  const json = JSON.stringify(config).toLowerCase();
  assert(!json.includes('secretkey') && !json.includes('privatekey') && !json.includes('keypair'));
});
