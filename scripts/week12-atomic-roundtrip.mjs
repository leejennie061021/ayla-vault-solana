/**
 * AYLA WEEK 12 — atomic Devnet proof: TVA -> TVB -> TVA -> sync_vault.
 *
 * Default: SIMULATION only, no wallet file read, no on-chain writes.
 * Optional real broadcast: --send --confirm-devnet (only after successful sim).
 * The three instructions share ONE transaction: if any fail, all revert.
 * Exact educational Devnet program/pool/PDAs only. Never for mainnet.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import {
  ComputeBudgetProgram, Keypair, PublicKey, TransactionInstruction,
  TransactionMessage, VersionedTransaction,
} from '@solana/web3.js';
import { getAccount, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from '@solana/spl-token';
import { assertDevnet, connection } from '../src/chain.js';

const pk = s => new PublicKey(s);
const PROGRAM = pk('2BwR6nNXmBkfuzEc87uuoh62Rv1dNi58Nw4inVjbX4Wc');
const ADMIN = pk('97inEGwJC7sAbDnAgKNPyAQFdiboKpMBUgWLayRihH48');
const TVA = pk('8KNgYgDPj7daWYgys7uz8neextzKamNV6ydPsh2NSWfm');
const TVB = pk('7R6eC8XnDyoGemLg6WcHpEKfBdFoUzKJwrwrHM2CBh59');
const POOL = pk('AivggrWKWfWiatkts38JJyMxDZ8C7t7mHqGdbSUpmyY5');
const CLMM = pk('DRayAUgENGQBKVaX8owNhgzkEDyoHTGVEGHVJT1E9pfH');
const MEMO = pk('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
const VAULT = pk('2fwHkVV1jbUGxDjLuujE1qVfzCLTexLmSELHEvugvEbK');
const RESERVE_A = pk('Auz5zfXErfm8szCfqY2vut5Vn7AwSMPvY459BfhFWZAL');
const RESERVE_B = pk('9t3bn5SjwTSNx77dhyot4ziHto6AeLAZCToBJNW6vbff');
const SHARE = pk('6a5nhzxZoQshrxF1ATNG4wZstfuJcT63VAqxcpMteedM');

// 6-decimal TVA and TVB; these are real min-output limits, NOT "1 raw".
const SWAP_A_IN = 100_000n;               // 0.100000 TVA
const MIN_TVB_OUT = 99_000n;             // 0.099000 TVB (>=99% of input)
const MIN_TVA_BACK = 98_000n;            // 0.098000 TVA (>=98% of input)
const ALL_AVAILABLE = 0xffff_ffff_ffff_ffffn; // Rust u64::MAX
const COMPUTE_LIMIT = 600_000;

const flags = new Set(process.argv.slice(2));
const allowed = new Set(['--send', '--confirm-devnet', '--help']);
for (const flag of flags) if (!allowed.has(flag)) throw new Error(`Unknown flag: ${flag}`);
if (flags.has('--help')) {
  console.log('Simulation: node scripts/week12-atomic-roundtrip.mjs');
  console.log('Broadcast (only after reviewing simulation): node scripts/week12-atomic-roundtrip.mjs --send --confirm-devnet');
  process.exit(0);
}
if (flags.has('--send') !== flags.has('--confirm-devnet')) {
  throw new Error('STOP: broadcast requires BOTH --send AND --confirm-devnet. Nothing sent.');
}
const sendMode = flags.has('--send');
const conn = connection(process.env.DEVNET_RPC);
await assertDevnet(conn);
const eq = (got, want, name) => { if (!got.equals(want)) throw new Error(`STOP ${name}: expected ${want}, got ${got}`); };
const requireInfo = (value, name) => { if (!value) throw new Error(`STOP: missing ${name}`); return value; };
const pubAt = (buffer, offset) => new PublicKey(buffer.subarray(offset, offset + 32));
const disc = (prefix, name) => createHash('sha256').update(`${prefix}:${name}`).digest().subarray(0, 8);
const k = (pubkey, isWritable = false, isSigner = false) => ({ pubkey, isWritable, isSigner });

const [programInfo, stateInfo, poolInfo, mintAInfo, mintBInfo, shareInfo] = await conn.getMultipleAccountsInfo([
  PROGRAM, VAULT, POOL, TVA, TVB, SHARE,
]);
if (!requireInfo(programInfo,'Ayla program').executable) throw new Error('STOP: Ayla program is not executable');
const s = requireInfo(stateInfo, 'VaultState');
eq(s.owner, PROGRAM, 'VaultState program owner');
if (!s.data.subarray(0, 8).equals(disc('account', 'VaultState')) || s.data.length < 218) {
  throw new Error('STOP: unexpected VaultState layout');
}
eq(pubAt(s.data, 8), ADMIN, 'Vault admin');
eq(pubAt(s.data, 40), TVA, 'Vault Token A');
eq(pubAt(s.data, 72), RESERVE_A, 'Vault reserve A');
eq(pubAt(s.data, 104), SHARE, 'Vault share mint');
eq(pubAt(s.data, 152), TVB, 'Vault Token B');
eq(pubAt(s.data, 184), RESERVE_B, 'Vault reserve B');
if (s.data[216] !== 0) throw new Error('STOP: Vault in_market is already true; do not start a new trade');
const stateTotal = s.data.readBigUInt64LE(136);
const stateShares = s.data.readBigUInt64LE(144);
if (stateTotal !== 10_000_000n || stateShares !== 10_000_000n) {
  throw new Error(`STOP: unexpected Vault state balances ${stateTotal}/${stateShares}; cannot auto-repeat`);
}
for (const [name, info] of [['TVA mint', mintAInfo], ['TVB mint', mintBInfo], ['SHARE mint', shareInfo]]) {
  eq(requireInfo(info, name).owner, TOKEN_PROGRAM_ID, `${name} owner`);
}
const [beforeA, beforeB, supply] = await Promise.all([
  getAccount(conn, RESERVE_A, 'confirmed', TOKEN_PROGRAM_ID),
  getAccount(conn, RESERVE_B, 'confirmed', TOKEN_PROGRAM_ID),
  conn.getTokenSupply(SHARE, 'confirmed'),
]);
eq(beforeA.mint, TVA, 'Vault A mint');
eq(beforeB.mint, TVB, 'Vault B mint');
eq(beforeA.owner, VAULT, 'Vault A authority');
eq(beforeB.owner, VAULT, 'Vault B authority');
if (beforeA.amount !== 10_000_000n || beforeB.amount !== 0n || BigInt(supply.value.amount) !== 10_000_000n) {
  throw new Error('STOP: must start with exactly 10 TVA, 0 TVB, 10 SHARE; nothing sent');
}
const p = requireInfo(poolInfo, 'Raydium pool');
eq(p.owner, CLMM, 'Raydium program owner');
if (p.data.length < 273 || !p.data.subarray(0, 8).equals(Buffer.from([247, 237, 227, 245, 215, 195, 222, 70]))) {
  throw new Error('STOP: unexpected Raydium pool data');
}
const config = pubAt(p.data, 9);
const poolMint0 = pubAt(p.data, 73);
const poolMint1 = pubAt(p.data, 105);
const poolVault0 = pubAt(p.data, 137);
const poolVault1 = pubAt(p.data, 169);
const observation = pubAt(p.data, 201);
const spacing = p.data.readUInt16LE(235);
const tick = p.data.readInt32LE(269);
eq(poolMint0, TVB, 'Raydium pool mint0');
eq(poolMint1, TVA, 'Raydium pool mint1');
if (spacing !== 60) throw new Error(`STOP: unexpected tick spacing ${spacing}`);

const tickWidth = 60 * spacing;
const tickStart = Math.floor(tick / tickWidth) * tickWidth;
function tickArrayPda(start) {
  const raw = Buffer.alloc(4);
  raw.writeInt32BE(start);
  return PublicKey.findProgramAddressSync([Buffer.from('tick_array'), POOL.toBuffer(), raw], CLMM)[0];
}
const tickCurrent = tickArrayPda(tickStart);
const tickPrev = tickArrayPda(tickStart - tickWidth);
const [bitmap] = PublicKey.findProgramAddressSync([
  Buffer.from('pool_tick_array_bitmap_extension'), POOL.toBuffer(),
], CLMM);
const [configInfo, observationInfo, poolVault0Info, poolVault1Info, tickInfo, prevTickInfo, bitmapInfo] =
  await conn.getMultipleAccountsInfo([config, observation, poolVault0, poolVault1, tickCurrent, tickPrev, bitmap]);
for (const [name, info] of [['AMM config', configInfo], ['observation', observationInfo], ['tick array current', tickInfo]]) {
  eq(requireInfo(info, name).owner, CLMM, `${name} owner`);
}
if (prevTickInfo) eq(prevTickInfo.owner, CLMM, 'previous tick array owner');
if (bitmapInfo) eq(bitmapInfo.owner, CLMM, 'bitmap extension owner');
for (const [name, info] of [['pool vault0', poolVault0Info], ['pool vault1', poolVault1Info]]) {
  eq(requireInfo(info, name).owner, TOKEN_PROGRAM_ID, `${name} owner`);
}
const [token0, token1] = await Promise.all([
  getAccount(conn, poolVault0, 'confirmed', TOKEN_PROGRAM_ID),
  getAccount(conn, poolVault1, 'confirmed', TOKEN_PROGRAM_ID),
]);
eq(token0.mint, TVB, 'pool vault0 mint');
eq(token1.mint, TVA, 'pool vault1 mint');
const optional = pubkey => pubkey ?? PROGRAM; // Anchor optional-account absence convention
function swapIx({ aToB, amountIn, minOut }) {
  const sourcePool = aToB ? poolVault1 : poolVault0;
  const targetPool = aToB ? poolVault0 : poolVault1;
  // Swap B->A can travel into the previous (-3600) tick array.
  // Include that array only if it really exists on-chain; simulator verifies CPI.
  const reverseExtraTick = !aToB && prevTickInfo ? tickPrev : null;
  const keys = [
    k(VAULT, true), k(RESERVE_A, true), k(RESERVE_B, true), k(TVA), k(TVB), k(ADMIN, false, true),
    k(CLMM), k(POOL, true), k(config), k(observation, true),
    k(sourcePool, true), k(targetPool, true),
    k(TOKEN_PROGRAM_ID), k(TOKEN_2022_PROGRAM_ID), k(MEMO),
    k(tickCurrent, true), k(optional(reverseExtraTick), Boolean(reverseExtraTick)), k(PROGRAM),
    k(optional(bitmapInfo ? bitmap : null), Boolean(bitmapInfo)),
  ];
  if (keys.length !== 19) throw new Error('STOP: swap account list is not 19');
  const amount = Buffer.alloc(8); amount.writeBigUInt64LE(amountIn);
  const min = Buffer.alloc(8); min.writeBigUInt64LE(minOut);
  return new TransactionInstruction({
    programId: PROGRAM, keys,
    data: Buffer.concat([disc('global', 'swap_from_vault'), amount, min, Buffer.from([aToB ? 1 : 0])]),
  });
}
const syncIx = new TransactionInstruction({
  programId: PROGRAM,
  keys: [
    k(VAULT, true), k(RESERVE_A), k(RESERVE_B), k(TVA), k(TVB),
    k(ADMIN, false, true), k(TOKEN_PROGRAM_ID),
  ],
  data: disc('global', 'sync_vault'),
});
const ixs = [
  ComputeBudgetProgram.setComputeUnitLimit({ units: COMPUTE_LIMIT }),
  swapIx({ aToB: true, amountIn: SWAP_A_IN, minOut: MIN_TVB_OUT }),
  swapIx({ aToB: false, amountIn: ALL_AVAILABLE, minOut: MIN_TVA_BACK }),
  syncIx,
];
const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed');
const vtx = new VersionedTransaction(new TransactionMessage({
  payerKey: ADMIN, recentBlockhash: blockhash, instructions: ixs,
}).compileToV0Message());
if (vtx.serialize().length > 1232) throw new Error(`STOP: transaction too large (${vtx.serialize().length})`);

console.log('\n=== AYLA / WEEK12 / ATOMIC ROUND-TRIP ===');
console.log('Devnet genesis verified. Mode:', sendMode ? 'SIMULATE, THEN (IF SAFE) SEND' : 'SIMULATION ONLY');
console.log('Program:', PROGRAM.toBase58());
console.log('Vault:', VAULT.toBase58());
console.log('Pool:', POOL.toBase58());
console.log('Tick:', tick, 'current array:', tickStart, tickCurrent.toBase58());
console.log('Previous tick array:', prevTickInfo ? tickPrev.toBase58() : 'NOT CREATED');
console.log('Bitmap extension:', bitmapInfo ? bitmap.toBase58() : 'NOT CREATED');
console.log('Actions in ONE transaction: 0.1 TVA -> TVB -> all TVB back to TVA -> sync_vault');
console.log('Min output A->B:', String(MIN_TVB_OUT), 'raw TVB');
console.log('Min output B->A:', String(MIN_TVA_BACK), 'raw TVA');
console.log('Unsigned transaction bytes:', vtx.serialize().length);

const result = await conn.simulateTransaction(vtx, {
  commitment: 'confirmed', sigVerify: false, replaceRecentBlockhash: true,
  accounts: { encoding: 'base64', addresses: [RESERVE_A.toBase58(), RESERVE_B.toBase58(), VAULT.toBase58()] },
});
const sim = result.value;
console.log('SIMULATION ERR:', sim.err === null ? 'null (success)' : JSON.stringify(sim.err));
console.log('COMPUTE UNITS:', sim.unitsConsumed ?? 'not returned');
const logs = sim.logs ?? [];
console.log('--- SIMULATION LOGS (last 95 lines) ---');
console.log(logs.slice(-95).join('\n') || '(none)');
const amountOf = entry => {
  if (!entry?.data || !Array.isArray(entry.data)) return null;
  const raw = Buffer.from(entry.data[0], 'base64');
  return raw.length < 72 ? null : raw.readBigUInt64LE(64);
};
const simulatedA = amountOf(sim.accounts?.[0]);
const simulatedB = amountOf(sim.accounts?.[1]);
const stateRaw = sim.accounts?.[2]?.data ? Buffer.from(sim.accounts[2].data[0], 'base64') : null;
const endMarket = stateRaw?.length >= 217 ? stateRaw[216] : null;
const endStateA = stateRaw?.length >= 144 ? stateRaw.readBigUInt64LE(136) : null;
console.log('SIMULATED VAULT A:', simulatedA === null ? 'missing account data' : String(simulatedA));
console.log('SIMULATED VAULT B:', simulatedB === null ? 'missing account data' : String(simulatedB));
console.log('SIMULATED in_market:', endMarket === null ? 'missing' : endMarket);
console.log('SIMULATED total_tokens:', endStateA === null ? 'missing' : String(endStateA));
const swapCount = logs.filter(x => x.includes('Instruction: SwapV2')).length;
const syncCount = logs.filter(x => x.includes('Instruction: SyncVault')).length;
const validated = sim.err === null && swapCount === 2 && syncCount === 1 &&
  simulatedA !== null && simulatedB === 0n && endMarket === 0 && endStateA === simulatedA &&
  simulatedA >= 9_998_000n && simulatedA <= 10_000_000n;
await mkdir('proof', { recursive: true });
const report = {
  rpc: 'Devnet', mode: sendMode ? 'sim-then-possible-send' : 'simulation-only',
  program: PROGRAM.toBase58(), vault: VAULT.toBase58(), pool: POOL.toBase58(),
  minTvaBackRaw: String(MIN_TVA_BACK), minTvbOutRaw: String(MIN_TVB_OUT),
  initialTvaRaw: String(beforeA.amount), simulatedTvaRaw: simulatedA?.toString() ?? null,
  simulatedTvbRaw: simulatedB?.toString() ?? null, simulatedInMarket: endMarket,
  simulationSlot: result.context.slot, simulationError: sim.err, swapCount, syncCount,
  computeUnits: sim.unitsConsumed ?? null, validated, logs,
};
await writeFile('proof/week12-atomic-roundtrip-simulation.json', JSON.stringify(report, null, 2));
if (!validated) {
  console.log('STOP: ATOMIC SIMULATION NOT VERIFIED. NO TRANSACTION SENT.');
  console.log('Report: proof/week12-atomic-roundtrip-simulation.json');
  process.exitCode = 1;
} else {
  console.log('PASS: 2 REAL Raydium CPIs + sync_vault in ONE atomic simulated transaction.');
  console.log('Report: proof/week12-atomic-roundtrip-simulation.json');
  if (!sendMode) console.log('NO TRANSACTION SENT. NO PRIVATE KEY READ.');
  else {
    // Do not read the local private key unless --send --confirm-devnet was provided.
    const walletPath = process.env.ANCHOR_WALLET ?? `${homedir()}/.config/solana/id.json`;
    const secret = JSON.parse(await readFile(walletPath, 'utf8'));
    const wallet = Keypair.fromSecretKey(Uint8Array.from(secret));
    eq(wallet.publicKey, ADMIN, 'sender / admin public key');
    // Recheck state immediately before signing; no automatic retries if network is ambiguous.
    const [stateNow, reserveANow, reserveBNow, poolNow, solBalance] = await Promise.all([
      conn.getAccountInfo(VAULT, 'confirmed'),
      getAccount(conn, RESERVE_A, 'confirmed', TOKEN_PROGRAM_ID),
      getAccount(conn, RESERVE_B, 'confirmed', TOKEN_PROGRAM_ID),
      conn.getAccountInfo(POOL, 'confirmed'),
      conn.getBalance(ADMIN, 'confirmed'),
    ]);
    if (!stateNow?.data.equals(s.data) || reserveANow.amount !== beforeA.amount ||
        reserveBNow.amount !== beforeB.amount || !poolNow?.data.equals(p.data)) {
      throw new Error('STOP: Vault balances/state or pool changed since preflight. Nothing sent. Re-run simulation.');
    }
    if (solBalance < 10_000_000) throw new Error('STOP: need at least 0.01 Devnet SOL for fees.');
    vtx.sign([wallet]);
    const signature = await conn.sendRawTransaction(vtx.serialize(), {
      skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 2,
    });
    console.log('SUBMITTED:', signature);
    console.log(`EXPLORER: https://explorer.solana.com/tx/${signature}?cluster=devnet`);
    const receipt = await conn.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, 'confirmed');
    if (receipt.value.err !== null) {
      console.log('TRANSACTION FAILED ON CHAIN:', JSON.stringify(receipt.value.err));
      process.exitCode = 1;
    } else {
      console.log('CONFIRMED: atomic 2 swaps + sync_vault');
      const [finalA, finalB, finalState] = await Promise.all([
        getAccount(conn, RESERVE_A), getAccount(conn, RESERVE_B), conn.getAccountInfo(VAULT),
      ]);
      console.log('FINAL TVA (raw):', String(finalA.amount));
      console.log('FINAL TVB (raw):', String(finalB.amount));
      console.log('FINAL in_market:', finalState?.data[216]);
      console.log('FINAL total_tokens (raw):', finalState?.data.readBigUInt64LE(136).toString());
    }
    await writeFile('proof/week12-atomic-roundtrip-tx.json', JSON.stringify({ signature, program: PROGRAM.toBase58(), pool: POOL.toBase58() }, null, 2));
  }
}
