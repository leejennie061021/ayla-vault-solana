/**
 * Stage C / Week13 — READ-ONLY Devnet clone manifest generator.
 * Does not access keys, send transactions, or change the chain.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { Connection, PublicKey } from '@solana/web3.js';
import { createHash } from 'node:crypto';
const pk = v => new PublicKey(v);
const BASE = 'https://api.devnet.solana.com';
const C = new Connection(process.env.DEVNET_RPC || BASE, 'confirmed');
const P = {
  program: pk('2BwR6nNXmBkfuzEc87uuoh62Rv1dNi58Nw4inVjbX4Wc'),
  clmm: pk('DRayAUgENGQBKVaX8owNhgzkEDyoHTGVEGHVJT1E9pfH'),
  metadata: pk('metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s'),
  pool: pk('AivggrWKWfWiatkts38JJyMxDZ8C7t7mHqGdbSUpmyY5'),
  vault: pk('2fwHkVV1jbUGxDjLuujE1qVfzCLTexLmSELHEvugvEbK'),
  reserveA: pk('Auz5zfXErfm8szCfqY2vut5Vn7AwSMPvY459BfhFWZAL'),
  reserveB: pk('9t3bn5SjwTSNx77dhyot4ziHto6AeLAZCToBJNW6vbff'),
  tva: pk('8KNgYgDPj7daWYgys7uz8neextzKamNV6ydPsh2NSWfm'),
  tvb: pk('7R6eC8XnDyoGemLg6WcHpEKfBdFoUzKJwrwrHM2CBh59'),
  share: pk('6a5nhzxZoQshrxF1ATNG4wZstfuJcT63VAqxcpMteedM'),
  admin: pk('97inEGwJC7sAbDnAgKNPyAQFdiboKpMBUgWLayRihH48'),
};
const expectedInstructions = ['swap_from_vault','sync_vault','initialize_position_guard','open_clmm_position','decrease_clmm_position','collect_clmm_fees','close_clmm_position'];
const idl = JSON.parse(await readFile('target/idl/simple_vault.json', 'utf8'));
const have = new Set(idl.instructions.map(i=>i.name));
for (const n of expectedInstructions) if (!have.has(n)) throw Error('STOP: Local IDL missing ' + n);
const disc = createHash('sha256').update('account:VaultState').digest().subarray(0,8);
const info = async (key,name) => {const i = await C.getAccountInfo(key,'confirmed'); if (!i) throw Error('STOP: Devnet missing '+name+' '+key); return i;};
const eq = (a,b,name) => {if (!a.equals(b)) throw Error(`STOP: ${name}: ${a} != ${b}`);};
const keyAt = (b,n) => pk(b.subarray(n,n+32));
const buf = (n) => {const out=Buffer.alloc(4);out.writeInt32BE(n);return out;};
const tickPda = start => PublicKey.findProgramAddressSync([Buffer.from('tick_array'),P.pool.toBuffer(),buf(start)],P.clmm)[0];
const [genesis,prog,state,pool] = await Promise.all([C.getGenesisHash(),info(P.program,'Ayla program'),info(P.vault,'vault'),info(P.pool,'CLMM pool')]);
if (!prog.executable) throw Error('STOP: Ayla program not executable');
eq(state.owner,P.program,'Vault owner');
eq(pool.owner,P.clmm,'pool owner');
if (!state.data.subarray(0,8).equals(disc) || state.data.length < 218) throw Error('STOP: Vault layout unexpected');
for (const [offset, expected, label] of [[8,P.admin,'admin'],[40,P.tva,'TVA'],[72,P.reserveA,'A reserve'],[104,P.share,'SHARE'],[152,P.tvb,'TVB'],[184,P.reserveB,'B reserve']]) eq(keyAt(state.data,offset),expected,label);
if (state.data[216] !== 0) throw Error('STOP: Devnet Vault is in_market, do not clone unexpected state');
const reserveA = await info(P.reserveA,'Vault TVA reserve');
const reserveB = await info(P.reserveB,'Vault TVB reserve');
const tokenOwner = pk('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
for (const [obj,label,mint] of [[reserveA,'A reserve',P.tva],[reserveB,'B reserve',P.tvb]]) {
  eq(obj.owner,tokenOwner,`${label} program`);
  eq(keyAt(obj.data,0),mint,`${label} mint`);
  eq(keyAt(obj.data,32),P.vault,`${label} PDA authority`);
}
if (reserveA.data.readBigUInt64LE(64) < 1_000_000n || reserveB.data.readBigUInt64LE(64) !== 0n) throw Error('STOP: unexpected Vault reserve balances');
if (!pool.data.subarray(0,8).equals(Buffer.from([247,237,227,245,215,195,222,70]))) throw Error('STOP: wrong Raydium pool discriminator');
const config = keyAt(pool.data,9), mint0=keyAt(pool.data,73), mint1=keyAt(pool.data,105),pool0=keyAt(pool.data,137),pool1=keyAt(pool.data,169),obs=keyAt(pool.data,201);
eq(mint0,P.tvb,'pool mint0');eq(mint1,P.tva,'pool mint1');
const spacing=pool.data.readUInt16LE(235),tick=pool.data.readInt32LE(269);
if (spacing !== 60 || Math.abs(tick)>2200) throw Error('STOP: pool tick out of preflight limits');
const lower=-2280, upper=2280;
const tickWidth=spacing*60;
const currentStart=Math.floor(tick/tickWidth)*tickWidth;
const neededStarts=[...new Set([currentStart,currentStart-tickWidth,Math.floor(lower/tickWidth)*tickWidth,Math.floor(upper/tickWidth)*tickWidth])];
const tickArrs = neededStarts.map(tickPda);
const [bitmap]=PublicKey.findProgramAddressSync([Buffer.from('pool_tick_array_bitmap_extension'),P.pool.toBuffer()],P.clmm);
const cloneKeys=[P.vault,P.reserveA,P.reserveB,P.tva,P.tvb,P.share,P.pool,config,obs,pool0,pool1,...tickArrs,bitmap];
const all=await C.getMultipleAccountsInfo(cloneKeys,'confirmed');
const clone=[];const optionalMissing=[];
for (let idx=0;idx<cloneKeys.length;idx++){
  const key=cloneKeys[idx],data=all[idx];
  if (data) clone.push(key.toBase58());
  else if (key.equals(bitmap)) optionalMissing.push(key.toBase58());
  else throw Error('STOP: missing account needed for cloned test: '+key);
}
const marker=PublicKey.findProgramAddressSync([Buffer.from('position_guard'),P.vault.toBuffer()],P.program)[0];
const markerInfo=await C.getAccountInfo(marker,'confirmed');
if(markerInfo) throw Error('STOP: unexpected existing Devnet PositionGuard; inspect before test');
const result={
  description:'Read-only Devnet snapshot for LOCAL Week13 testing. NO PRIVATE KEYS.',
  genesis, program:P.program.toBase58(),clmm:P.clmm.toBase58(),metadata:P.metadata.toBase58(),
  pool:P.pool.toBase58(), vault:P.vault.toBase58(), admin:P.admin.toBase58(),
  tva:P.tva.toBase58(),tvb:P.tvb.toBase58(),reserveA:P.reserveA.toBase58(),reserveB:P.reserveB.toBase58(),
  guard:marker.toBase58(),config:config.toBase58(),observation:obs.toBase58(),pool0:pool0.toBase58(),pool1:pool1.toBase58(),
  spacing,tick,lower,upper,tickWidth,
  tickArrays:Object.fromEntries(neededStarts.map((start,i)=>[start,tickArrs[i].toBase58()])),
  bitmap:all[cloneKeys.length-1] ? bitmap.toBase58():null,
  reserveARaw:String(reserveA.data.readBigUInt64LE(64)),reserveBRaw:String(reserveB.data.readBigUInt64LE(64)),
  clone,optionalMissing,
};
await mkdir('proof',{recursive:true});
await writeFile('proof/week13-local-manifest.json',JSON.stringify(result,null,2)+'\n');
console.log('PASS: Devnet source accounts and StageC IDL checks');
console.log('Devnet pool tick:',tick,'/ spacing',spacing);
console.log('TVA balance:',result.reserveARaw,'TVB balance:',result.reserveBRaw);
console.log('PositionGuard on Devnet: NOT CREATED (expected)');
console.log('Clone accounts:',clone.length,'Missing optional:',optionalMissing.length);
console.log('Manifest: proof/week13-local-manifest.json');
console.log('NO TRANSACTIONS. NO WALLET KEY READ.');
