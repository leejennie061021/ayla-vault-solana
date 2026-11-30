/**
 * Week 13: local-only cloned Devnet CLMM end-to-end smoke test.
 * Defaults to READ-ONLY PREVIEW.
 * Real local operations require TWO flags: --run-local --confirm-local
 * Does NOT support broadcasting to Devnet or mainnet.
 * Use only with scripts/week13-start-local.sh (fresh cloned local validator).
 * Intentionally uses 0 min-out for LOCAL exit testing; NOT for Devnet trading.
 */
import {createHash} from 'node:crypto';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {homedir} from 'node:os';
import {
  Connection, PublicKey, Keypair, ComputeBudgetProgram, TransactionInstruction,
  TransactionMessage, VersionedTransaction, SYSVAR_RENT_PUBKEY,
  SystemProgram, LAMPORTS_PER_SOL
} from '@solana/web3.js';
import {
  getAccount, getAssociatedTokenAddressSync, ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID
} from '@solana/spl-token';
const localUrl='http://127.0.0.1:18999';
const flags=new Set(process.argv.slice(2));
const allowed=new Set(['--run-local','--confirm-local']);
for(const f of flags) if(!allowed.has(f)) throw Error('Unknown argument '+f);
if(flags.has('--run-local') !== flags.has('--confirm-local')) throw Error('STOP: to modify LOCAL validator use BOTH --run-local --confirm-local');
const mutating=flags.has('--run-local');
const pk=v=>new PublicKey(v);
const manifest=JSON.parse(await readFile('proof/week13-local-manifest.json','utf8'));
const idl=JSON.parse(await readFile('target/idl/simple_vault.json','utf8'));
const program=pk(manifest.program), CLMM=pk(manifest.clmm), VAULT=pk(manifest.vault), GUARD=pk(manifest.guard);
const ADMIN=pk(manifest.admin), POOL=pk(manifest.pool), RESERVE_A=pk(manifest.reserveA), RESERVE_B=pk(manifest.reserveB);
const TVA=pk(manifest.tva), TVB=pk(manifest.tvb), METADATA=pk(manifest.metadata), MEMO=pk('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
const CONFIG=pk(manifest.config), OBS=pk(manifest.observation), POOL_0=pk(manifest.pool0),POOL_1=pk(manifest.pool1);
const conn=new Connection(localUrl,'confirmed');
let actualGenesis;
try {actualGenesis=await conn.getGenesisHash();}catch(e){throw Error('STOP: local validator is not running on 18999. '+e.message);}
if(actualGenesis===manifest.genesis) throw Error('STOP: RPC has DEVNET genesis. No sends allowed.');
const eq=(a,b,name)=>{if(!a.equals(b))throw Error(`STOP ${name}: ${a} != ${b}`);};
const requireInfo=async (p,n)=>{const x=await conn.getAccountInfo(p,'confirmed');if(!x)throw Error(`STOP: missing local ${n} ${p}`);return x;};
const [prog,ray,pool,state]=await Promise.all([
  requireInfo(program,'Ayla program'),requireInfo(CLMM,'Raydium program'),
  requireInfo(POOL,'pool'),requireInfo(VAULT,'Vault'),
]);
if(!prog.executable || !ray.executable) throw Error('STOP: program not executable; start cloned validator');
eq(pool.owner,CLMM,'pool owner');eq(state.owner,program,'state owner');
const disc=(pre,name)=>createHash('sha256').update(pre+':'+name).digest().subarray(0,8);
if(!state.data.subarray(0,8).equals(disc('account','VaultState')))throw Error('STOP: wrong state discriminator');
if(!state.data.subarray(8,40).equals(ADMIN.toBuffer()))throw Error('STOP: unexpected admin');
const stateMarket=()=>state.data[216];
const guardInfo=await conn.getAccountInfo(GUARD,'confirmed');
const initBalanceA=await getAccount(conn,RESERVE_A,'confirmed',TOKEN_PROGRAM_ID);
const initBalanceB=await getAccount(conn,RESERVE_B,'confirmed',TOKEN_PROGRAM_ID);
console.log('\n=== WEEK 13 / LOCAL-ONLY CLMM TEST ===');
console.log('RPC:',localUrl,'Genesis:',actualGenesis.slice(0,18)+'...');
console.log('Mode:',mutating?'LOCAL TEST TRANSACTIONS':'READ ONLY (default)');
console.log('CLMM and StageC program executable: YES');
console.log('Vault TVA:',String(initBalanceA.amount),'TVB:',String(initBalanceB.amount));
console.log('Current in_market:',stateMarket(),'PositionGuard:',guardInfo?'EXISTS':'NOT CREATED');
console.log('Devnet can never receive a transaction from this script.');
if(!mutating){
  if(initBalanceA.amount<1_000_000n || initBalanceB.amount!==0n || stateMarket()!==0) throw Error('STOP: local state not fresh; restart local validator');
  if(guardInfo) throw Error('STOP: guard already exists; restart local validator for clean test');
  console.log('PREVIEW OK. Next: node scripts/week13-local-cycle.mjs --run-local --confirm-local');
  process.exit(0);
}
if(initBalanceA.amount<1_000_000n || initBalanceB.amount!==0n || stateMarket()!==0 || guardInfo) {
  throw Error('STOP: local state not pristine. Stop local validator and restart with --reset.');
}
// Keys are read only in explicit local transaction mode; no secrets leave this machine.
const path=process.env.ANCHOR_WALLET??`${homedir()}/.config/solana/id.json`;
const wallet=Keypair.fromSecretKey(Uint8Array.from(JSON.parse(await readFile(path,'utf8'))));
eq(wallet.publicKey,ADMIN,'local admin wallet');
const ops=[];
const out=async ()=>{await mkdir('proof',{recursive:true});await writeFile('proof/week13-local-integration.json',JSON.stringify({network:'local-only',url:localUrl,originalDevnetGenesis:manifest.genesis,localGenesis:actualGenesis,ops},null,2)+'\n')};
process.on('SIGINT',()=>{console.log('Interrupted. Local validator remains separate.');});
const u64=v=>{const x=Buffer.alloc(8);x.writeBigUInt64LE(BigInt(v));return x};
const i32=v=>{const x=Buffer.alloc(4);x.writeInt32LE(Number(v));return x};
const u128=v=>{const x=Buffer.alloc(16);const n=BigInt(v);x.writeBigUInt64LE(n&((1n<<64n)-1n));x.writeBigUInt64LE(n>>64n,8);return x};
function ix(name,args={},accounts={}){
 const def=idl.instructions.find(x=>x.name===name);if(!def)throw Error('IDL missing '+name);
 let data=Buffer.from(def.discriminator ?? disc('global',name));
 if(name==='swap_from_vault')data=Buffer.concat([data,u64(args.amount),u64(args.min),Buffer.from([args.aToB?1:0])]);
 if(name==='open_clmm_position')data=Buffer.concat([data,i32(args.low),i32(args.high),i32(args.startLo),i32(args.startHi),u64(args.maxB),u64(args.maxA)]);
 if(name==='decrease_clmm_position')data=Buffer.concat([data,u128(args.liquidity),u64(args.minB),u64(args.minA)]);
 const keys=def.accounts.map(a=>{
   const value=accounts[a.name]??a.address??(a.optional?program:null);
   if(!value)throw Error(`Missing ${name}.${a.name}`);
   const key=pk(value);
   const missingOptional=a.optional&&key.equals(program);
   return {pubkey:key,isSigner:Boolean(a.signer)&&!missingOptional,isWritable:Boolean(a.writable)&&!missingOptional};
 });
 return new TransactionInstruction({programId:program,keys,data});
}
async function submit(label,instructions,signers=[]){
 const {blockhash,lastValidBlockHeight}=await conn.getLatestBlockhash('confirmed');
 const msg=new TransactionMessage({payerKey:ADMIN,recentBlockhash:blockhash,instructions:[
   ComputeBudgetProgram.setComputeUnitLimit({units:1_200_000}),...instructions
 ]}).compileToV0Message();
 const tx=new VersionedTransaction(msg);
 const size=tx.serialize().length;
 if(size>1232)throw Error(`STOP ${label}: transaction too big (${size} bytes)`);
 const sim=await conn.simulateTransaction(tx,{sigVerify:false,replaceRecentBlockhash:true,commitment:'confirmed'});
 if(sim.value.err){
  const last=(sim.value.logs??[]).slice(-35).join('\n');
  console.log(`\nSTOP ${label} SIMULATION FAILED:\n`,JSON.stringify(sim.value.err),'\n',last);
  await out();throw Error(label+': local simulation error. No onchain TX for this step. Reset LOCAL validator to retry.');
 }
 tx.sign([wallet,...signers]);
 const signature=await conn.sendRawTransaction(tx.serialize(),{skipPreflight:false,preflightCommitment:'confirmed',maxRetries:2});
 const result=await conn.confirmTransaction({signature,blockhash,lastValidBlockHeight},'confirmed');
 if(result.value.err)throw Error(`STOP ${label} onchain: ${JSON.stringify(result.value.err)}; tx=${signature}`);
 console.log('CONFIRMED LOCAL:',label,signature);
 ops.push({label,signature,computeUnits:sim.value.unitsConsumed??null});await out();
 return signature;
}
const tip=await conn.requestAirdrop(ADMIN,5*LAMPORTS_PER_SOL);
await conn.confirmTransaction(tip,'confirmed');
console.log('LOCAL airdrop confirmed (NOT Devnet)');
await submit('1 Initialize PositionGuard',[ix('initialize_position_guard',{}, {
 vault_state:VAULT,position_guard:GUARD,admin:ADMIN,system_program:SystemProgram.programId
})]);
const infoGuard=await requireInfo(GUARD,'position guard');
if(infoGuard.data.length<138||infoGuard.data[136]!==0)throw Error('Guard init invalid');
console.log('PASS: Guard created, active=false');
// Existing CLMM pool uses TVB token0 and TVA token1, 60-tick spacing.
const tickWidth=manifest.tickWidth;
const currentStart=Math.floor(manifest.tick/tickWidth)*tickWidth;
const tick=(t)=>{const v=manifest.tickArrays[String(t)];if(!v)throw Error('Uncloned tick array '+t);return pk(v)};
const current=tick(currentStart),prev=tick(currentStart-tickWidth);
function swap(direction,amount,min){
 return ix('swap_from_vault',{amount,min,aToB:direction},{
  vault_state:VAULT,vault_token_account_a:RESERVE_A,vault_token_account_b:RESERVE_B,
  mint_a:TVA,mint_b:TVB,admin:ADMIN,clmm_program:CLMM,pool_state:POOL,
  amm_config:CONFIG,observation_state:OBS,
  pool_input_vault:direction?POOL_1:POOL_0,pool_output_vault:direction?POOL_0:POOL_1,
  token_program:TOKEN_PROGRAM_ID,token_program_2022:TOKEN_2022_PROGRAM_ID,memo_program:MEMO,
  tick_array_0:current,tick_array_1:direction?program:prev,tick_array_2:program,
  tick_array_bitmap_extension:manifest.bitmap?pk(manifest.bitmap):program,
 });
}
await submit('2 Swap 1.0 TVA to TVB',[swap(true,1_000_000n,850_000n)]);
const gotB=await getAccount(conn,RESERVE_B,'confirmed',TOKEN_PROGRAM_ID);
const gotA=await getAccount(conn,RESERVE_A,'confirmed',TOKEN_PROGRAM_ID);
if(gotB.amount<850_000n||gotA.amount===0n)throw Error('STOP: swap balances unexpected');
const swState=await requireInfo(VAULT,'vault after swap');if(swState.data[216]!==1)throw Error('STOP: swap did not mark in_market');
console.log('PASS: swap populated TVB and locked Vault');
const nft=Keypair.generate(); // ephemeral test-only nft mint keypair
const nftMint=nft.publicKey;
const nftAta=getAssociatedTokenAddressSync(nftMint,VAULT,true,TOKEN_PROGRAM_ID,ASSOCIATED_TOKEN_PROGRAM_ID);
const [personal]=PublicKey.findProgramAddressSync([Buffer.from('position'),nftMint.toBuffer()],CLMM);
const [metadataPda]=PublicKey.findProgramAddressSync([Buffer.from('metadata'),METADATA.toBuffer(),nftMint.toBuffer()],METADATA);
const protoSeed=Buffer.from('position');
const [protocolPosition]=PublicKey.findProgramAddressSync([
 protoSeed, POOL.toBuffer(), Buffer.from(i32(manifest.lower)).reverse(),Buffer.from(i32(manifest.upper)).reverse()
],CLMM);
// Both ticks are within previously initialized arrays, from Week11 position.
const lowerStart=Math.floor(manifest.lower/tickWidth)*tickWidth;
const upperStart=Math.floor(manifest.upper/tickWidth)*tickWidth;
const tickLo=tick(lowerStart),tickHi=tick(upperStart);
const common={
 vault_state:VAULT,position_guard:GUARD,admin:ADMIN,position_nft_account:nftAta,
 personal_position:personal,pool_state:POOL,protocol_position:protocolPosition,
 pool_token_vault_0:POOL_0,pool_token_vault_1:POOL_1,
 tick_array_lower:tickLo,tick_array_upper:tickHi,
 vault_token_account_b:RESERVE_B,vault_token_account_a:RESERVE_A,
 mint_a:TVA,mint_b:TVB,token_program:TOKEN_PROGRAM_ID,token_program_2022:TOKEN_2022_PROGRAM_ID,
 memo_program:MEMO,clmm_program:CLMM,
};
const opening={...common,
 position_nft_mint:nftMint,metadata_account:metadataPda,
 rent:SYSVAR_RENT_PUBKEY,system_program:SystemProgram.programId,
 associated_token_program:ASSOCIATED_TOKEN_PROGRAM_ID,metadata_program:METADATA
};
await submit('3 Open CLMM NFT owned by Vault',[ix('open_clmm_position',{
  low:manifest.lower,high:manifest.upper,startLo:lowerStart,startHi:upperStart,
  maxB:700_000n,maxA:250_000n
},opening)],[nft]);
const nftHolding=await getAccount(conn,nftAta,'confirmed',TOKEN_PROGRAM_ID);
eq(nftHolding.owner,VAULT,'NFT token owner');
if(nftHolding.amount!==1n)throw Error('STOP: Vault does not hold exactly one NFT');
const pos=await requireInfo(personal,'Raydium personal position');
eq(pos.owner,CLMM,'Raydium personal position program');
const openedLiquidity=pos.data.readBigUInt64LE(81)+(pos.data.readBigUInt64LE(89)<<64n);
if(openedLiquidity===0n)throw Error('STOP: NFT position has zero liquidity');
const guardAfterOpen=await requireInfo(GUARD,'guard after open');
if(guardAfterOpen.data[136]!==1)throw Error('STOP: position guard not active');
eq(pk(guardAfterOpen.data.subarray(72,104)),nftMint,'guard recorded NFT mint');
console.log('PASS: Vault owns NFT, liquidity:',String(openedLiquidity),'guard active=true');
// The key negative test: an active position forbids sync even if other preconditions were met.
const sync=ix('sync_vault',{}, {
 vault_state:VAULT,position_guard:GUARD,vault_token_account_a:RESERVE_A,vault_token_account_b:RESERVE_B,
 mint_a:TVA,mint_b:TVB,admin:ADMIN,asset_program:TOKEN_PROGRAM_ID
});
const blockedBlockhash=(await conn.getLatestBlockhash('confirmed')).blockhash;
const blockedTx=new VersionedTransaction(new TransactionMessage({payerKey:ADMIN,recentBlockhash:blockedBlockhash,instructions:[sync]}).compileToV0Message());
const blocked=await conn.simulateTransaction(blockedTx,{sigVerify:false,replaceRecentBlockhash:true,commitment:'confirmed'});
if(blocked.value.err===null)throw Error('STOP: sync_vault unexpectedly accepted during an active CLMM position');
const blockedLogs=(blocked.value.logs??[]).join('\n');
if(!blockedLogs.includes('ActiveClmmPosition'))throw Error('STOP: sync_vault failed for unexpected reason: '+blockedLogs.slice(-1700));
console.log('PASS: sync_vault blocked by active PositionGuard');
await submit('4 Collect CLMM fees',[ix('collect_clmm_fees',{},common)]);
const guardAfterFees=await requireInfo(GUARD,'guard after collect');if(guardAfterFees.data[136]!==1)throw Error('STOP: collection cleared guard unexpectedly');
await submit('5 Decrease all CLMM liquidity',[ix('decrease_clmm_position',{
 liquidity:openedLiquidity,minB:0n,minA:0n // LOCAL TEST only, never use 0 slippage on Devnet!
},common)]);
const posAfter=await requireInfo(personal,'position after decrease');
const finalLiq=posAfter.data.readBigUInt64LE(81)+(posAfter.data.readBigUInt64LE(89)<<64n);
if(finalLiq!==0n)throw Error('STOP: position not drained');
const guardBeforeClose=await requireInfo(GUARD,'guard before close');
if(guardBeforeClose.data[136]!==1)throw Error('STOP: guard released before close');
await submit('6 Close CLMM position',[ix('close_clmm_position',{}, {
 vault_state:VAULT,position_guard:GUARD,admin:ADMIN,
 position_nft_mint:nftMint,position_nft_account:nftAta,personal_position:personal,
 system_program:SystemProgram.programId,token_program:TOKEN_PROGRAM_ID,clmm_program:CLMM
})]);
const closedGuard=await requireInfo(GUARD,'closed position guard');
if(closedGuard.data[136]!==0)throw Error('STOP: guard remains active after close');
const endedPosition=await conn.getAccountInfo(personal,'confirmed');
if(endedPosition)throw Error('STOP: personal position not closed');
console.log('PASS: Raydium NFT position closed and guard cleared');
// Swap all remaining TVB into TVA, then sync share accounting.
const bBeforeEnd=await getAccount(conn,RESERVE_B,'confirmed',TOKEN_PROGRAM_ID);
if(bBeforeEnd.amount>0n)await submit('7 Swap residual TVB to TVA',[swap(false,0xffffffffffffffffn,1n)]);
await submit('8 Sync vault',[sync]);
const [finalA,finalB,finalState,finalGuard]=await Promise.all([
 getAccount(conn,RESERVE_A,'confirmed',TOKEN_PROGRAM_ID),getAccount(conn,RESERVE_B,'confirmed',TOKEN_PROGRAM_ID),
 requireInfo(VAULT,'vault after sync'),requireInfo(GUARD,'guard after sync')
]);
if(finalB.amount!==0n || finalState.data[216]!==0 || finalGuard.data[136]!==0 || finalState.data.readBigUInt64LE(136)!==finalA.amount) {
 throw Error('STOP: post-cycle vault invariant failed');
}
console.log('\nPASS: FULL LOCAL CLMM ROUNDTRIP VERIFIED');
console.log('Final TVA raw:',String(finalA.amount),'TVB:',String(finalB.amount),'in_market:',finalState.data[216],'guard active:',finalGuard.data[136]);
console.log('NFT owner was Vault PDA:',VAULT.toBase58());
ops.push({label:'FINAL VERIFIED',tvaRaw:String(finalA.amount),tvbRaw:String(finalB.amount),inMarket:false,guardActive:false,nftMint:nftMint.toBase58(),position:personal.toBase58()});
await out();
console.log('Proof:', 'proof/week13-local-integration.json');
console.log('NO DEVNET TRANSACTIONS. Devnet balances and Week11 NFT unchanged.');
