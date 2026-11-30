/**
 * AYLA WEEK 12 — Devnet CPI swap SIMULATION, never sends a transaction.
 * Simulates an exact-input TVA -> TVB Raydium CLMM swap USING THE VAULT PDA.
 * No private key file is read and --send is intentionally not supported.
 * This script is for the exact educational Devnet pool / mint / Vault addresses.
 */
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import {
  ComputeBudgetProgram, PublicKey, TransactionInstruction,
  TransactionMessage, VersionedTransaction,
} from '@solana/web3.js';
import { getAccount, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from '@solana/spl-token';
import { assertDevnet, connection } from '../src/chain.js';

const pk = text => new PublicKey(text);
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
const AMOUNT_IN = 100_000n;    // 0.100000 TVA, only in simulation
const SIMULATION_MIN_OUT = 1n; // for measuring output only; NOT safe for broadcasting
const optionSet = new Set(process.argv.slice(2));
if ([...optionSet].some(x => x !== '--help')) {
  throw new Error('Only SIMULATION is supported. This script NEVER implements --send.');
}
if (optionSet.has('--help')) {
  console.log('Run: node scripts/week12-swap-simulate.mjs   (Devnet simulation, no wallet/key, no tx)');
  process.exit(0);
}
const conn = connection(process.env.DEVNET_RPC);
await assertDevnet(conn);
const equal = (a, b, name) => {
  if (!a.equals(b)) throw new Error(`STOP: ${name}: expected ${b}, got ${a}`);
};
const pubAt = (buffer, offset) => new PublicKey(buffer.subarray(offset, offset + 32));
const accountDiscriminator = name => createHash('sha256').update(`account:${name}`).digest().subarray(0, 8);
const instructionDiscriminator = name => createHash('sha256').update(`global:${name}`).digest().subarray(0, 8);
const get = (value, name) => {
  if (!value) throw new Error(`STOP: Missing on-chain ${name}`);
  return value;
};
const [programInfo, stateInfo, poolInfo, mintAInfo, mintBInfo, shareInfo] = await conn.getMultipleAccountsInfo([
  PROGRAM, VAULT, POOL, TVA, TVB, SHARE,
]);
if (!get(programInfo, 'Ayla program').executable) throw new Error('STOP: Ayla program is not executable');
const s = get(stateInfo,'VaultState');
equal(s.owner, PROGRAM,'VaultState owner');
if (!s.data.subarray(0,8).equals(accountDiscriminator('VaultState'))) throw new Error('STOP: VaultState discriminator mismatch');
if (s.data.length < 218) throw new Error('STOP: old/incompatible VaultState layout');
equal(pubAt(s.data,8),ADMIN,'Vault admin');
equal(pubAt(s.data,40),TVA,'Vault mint A');
equal(pubAt(s.data,72),RESERVE_A,'Vault reserve A');
equal(pubAt(s.data,104),SHARE,'Vault SHARE mint');
equal(pubAt(s.data,152),TVB,'Vault mint B');
equal(pubAt(s.data,184),RESERVE_B,'Vault reserve B');
if (s.data[216] !== 0) throw new Error('STOP: in_market = true; do not attempt a new first swap');
const stateTotal = s.data.readBigUInt64LE(136);
const shareTotal = s.data.readBigUInt64LE(144);
if (stateTotal !== 10_000_000n || shareTotal !== 10_000_000n) {
  throw new Error(`STOP: expected original 10 TVA/10 SHARE; got ${stateTotal}/${shareTotal}`);
}
for (const [name, ai] of [['TVA mint', mintAInfo],['TVB mint', mintBInfo],['SHARE mint', shareInfo]]) {
  equal(get(ai,name).owner,TOKEN_PROGRAM_ID,`${name} program`);
}
const [aAccount,bAccount] = await Promise.all([
  getAccount(conn, RESERVE_A, 'confirmed', TOKEN_PROGRAM_ID),
  getAccount(conn, RESERVE_B, 'confirmed', TOKEN_PROGRAM_ID),
]);
equal(aAccount.mint,TVA,'reserve A mint');
equal(bAccount.mint,TVB,'reserve B mint');
equal(aAccount.owner,VAULT,'reserve A authority');
equal(bAccount.owner,VAULT,'reserve B authority');
if (aAccount.amount !== 10_000_000n || bAccount.amount !== 0n) {
  throw new Error(`STOP: expected 10 TVA and 0 TVB, got ${aAccount.amount} / ${bAccount.amount}`);
}
const p = get(poolInfo,'Raydium pool');
equal(p.owner,CLMM,'pool program owner');
if (p.data.length < 273) throw new Error('STOP: pool account too small');
if (!p.data.subarray(0,8).equals(Buffer.from([247,237,227,245,215,195,222,70]))) throw new Error('STOP: wrong Raydium pool discriminator');
const config = pubAt(p.data,9);
const mint0 = pubAt(p.data,73);  // in this pool token 0 = TVB
const mint1 = pubAt(p.data,105); // in this pool token 1 = TVA
const poolVault0 = pubAt(p.data,137);
const poolVault1 = pubAt(p.data,169);
const observation = pubAt(p.data,201);
const spacing = p.data.readUInt16LE(235);
const tick = p.data.readInt32LE(269);
equal(mint0,TVB,'Raydium mint0');
equal(mint1,TVA,'Raydium mint1');
if (spacing !== 60) throw new Error(`STOP: expected spacing 60, got ${spacing}`);
// Raydium tick-array PDA: ["tick_array", pool, start-index as i32 big-endian].
// One array covers 60 ticks, each spaced by 60 -> width 3600.
const width = 60 * spacing;
const tickStart = Math.floor(tick / width) * width;
const tickBytes = Buffer.alloc(4);
tickBytes.writeInt32BE(tickStart);
const [tickArray0] = PublicKey.findProgramAddressSync([
  Buffer.from('tick_array'),POOL.toBuffer(),tickBytes,
],CLMM);
const [bitmap] = PublicKey.findProgramAddressSync([
  Buffer.from('pool_tick_array_bitmap_extension'),POOL.toBuffer(),
],CLMM);
const [configInfo, observationInfo, poolVault0Info, poolVault1Info, tickInfo, bitmapInfo] = await conn.getMultipleAccountsInfo([
  config,observation,poolVault0,poolVault1,tickArray0,bitmap,
]);
for (const [name,info] of [
  ['CLMM config',configInfo],['observation',observationInfo],['tick array',tickInfo],
]) equal(get(info,name).owner,CLMM,`${name} owner`);
if (bitmapInfo) equal(bitmapInfo.owner,CLMM,'bitmap owner');
for (const [name,info] of [['pool vault0',poolVault0Info], ['pool vault1',poolVault1Info]]) {
  equal(get(info,name).owner,TOKEN_PROGRAM_ID,`${name} token program owner`);
}
const [poolA,poolB] = await Promise.all([
  getAccount(conn,poolVault1,'confirmed',TOKEN_PROGRAM_ID),
  getAccount(conn,poolVault0,'confirmed',TOKEN_PROGRAM_ID),
]);
equal(poolA.mint,TVA,'pool input mint');
equal(poolB.mint,TVB,'pool output mint');

const k = (pubkey, isWritable=false, isSigner=false) => ({pubkey,isWritable,isSigner});
// IDL fixed order, 19 accounts. Option<UncheckedAccount> absent == own program ID.
// Raydium only sees tick_array_0 and bitmap (if it exists), since the
// on-chain Ayla program builds the Raydium CPI from named accounts.
const keys = [
  k(VAULT,true),k(RESERVE_A,true),k(RESERVE_B,true),k(TVA),k(TVB),k(ADMIN,false,true),
  k(CLMM),k(POOL,true),k(config),k(observation,true),
  k(poolVault1,true),k(poolVault0,true),
  k(TOKEN_PROGRAM_ID),k(TOKEN_2022_PROGRAM_ID),k(MEMO),
  k(tickArray0,true),k(PROGRAM),k(PROGRAM),
  bitmapInfo ? k(bitmap,true) : k(PROGRAM),
];
if (keys.length !== 19) throw new Error('Instruction keys mismatch');
const amountBuf = Buffer.alloc(8); amountBuf.writeBigUInt64LE(AMOUNT_IN);
const minBuf = Buffer.alloc(8); minBuf.writeBigUInt64LE(SIMULATION_MIN_OUT);
const data = Buffer.concat([instructionDiscriminator('swap_from_vault'),amountBuf,minBuf,Buffer.from([1])]);
const ix = new TransactionInstruction({ programId:PROGRAM, keys, data });
const bh = (await conn.getLatestBlockhash('confirmed')).blockhash;
const msg = new TransactionMessage({
  payerKey:ADMIN, recentBlockhash:bh,
  instructions:[ComputeBudgetProgram.setComputeUnitLimit({units:1_200_000}),ix],
}).compileToV0Message();
const vtx = new VersionedTransaction(msg); // unsigned intentionally
console.log('\n=== AYLA / WEEK12 / REAL RAYDIUM CPI SIMULATION ===');
console.log('Network: Devnet, verified');
console.log('Mode: SIMULATION ONLY; no wallet file, no signatures, no sends');
console.log('VAULT:',VAULT.toBase58());
console.log('POOL:',POOL.toBase58());
console.log('Pool current tick:',tick,'tick spacing:',spacing);
console.log('Tick array start:',tickStart,'PDA:',tickArray0.toBase58());
console.log('Bitmap extension:',bitmapInfo?bitmap.toBase58():'none');
console.log('Input:',String(AMOUNT_IN),'raw = 0.1 TVA');
console.log('Min out:',String(SIMULATION_MIN_OUT),'raw; ONLY used in dry-run to measure output');
console.log('This unsigned simulation cannot spend tokens or SOL.');
const result = await conn.simulateTransaction(vtx, {
  commitment:'confirmed', sigVerify:false, replaceRecentBlockhash:true,
  accounts:{encoding:'base64',addresses:[RESERVE_A.toBase58(),RESERVE_B.toBase58()]},
});
const sim = result.value;
console.log('SIMULATION ERR:',sim.err===null?'null (success)':JSON.stringify(sim.err));
console.log('COMPUTE UNITS:',sim.unitsConsumed ?? 'not reported');
const logs = sim.logs ?? [];
console.log('--- TRANSACTION LOGS (last up to 85 lines) ---');
console.log(logs.slice(-85).join('\n') || '(no logs returned)');
let simulatedA=null,simulatedB=null;
for (const [index,name] of [[0,'A'],[1,'B']]) {
  const account = sim.accounts?.[index];
  if (account?.data && Array.isArray(account.data)) {
    const raw = Buffer.from(account.data[0],'base64');
    if (raw.length >= 72) {
      const value = raw.readBigUInt64LE(64).toString();
      if (index===0) simulatedA=value; else simulatedB=value;
      console.log(`SIMULATED VAULT ${name} BALANCE (raw):`,value);
    }
  }
}
const output = simulatedB===null ? null : BigInt(simulatedB) - bAccount.amount;
if (sim.err===null && output !== null) console.log('SIMULATED RECEIVED TVB (raw):',String(output));
await mkdir('proof',{recursive:true});
const report = {
  network:'devnet',mode:'simulation-only',pool:POOL.toBase58(),vault:VAULT.toBase58(),
  amountInRaw:String(AMOUNT_IN),minOutRawOnlyForSimulation:String(SIMULATION_MIN_OUT),
  tick,tickStart,tickArray0:tickArray0.toBase58(),bitmap:bitmapInfo?bitmap.toBase58():null,
  resultSlot:result.context.slot,error:sim.err,unitsConsumed:sim.unitsConsumed,
  before:{a:aAccount.amount.toString(),b:bAccount.amount.toString()},
  simulatedAfter:{a:simulatedA,b:simulatedB},receivedB:output===null?null:String(output),logs,
};
await writeFile('proof/week12-swap-simulation.json',JSON.stringify(report,null,2));
console.log('PUBLIC REPORT: proof/week12-swap-simulation.json');
if (sim.err!==null) {
  console.log('SIMULATION FAILED — DO NOT SEND. Paste the logs so we can fix the CPI accounts.');
  process.exitCode=1;
} else {
  console.log('SIMULATION PASSED — NO transaction was sent. Before a real swap we will choose a safe minimum_amount_out.');
}
