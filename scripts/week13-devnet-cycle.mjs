/**
 * Ayla Vault Week13: guarded, resumable Devnet test transaction runner.
 * Source: the user's verified StageC IDL and successful local-only cycle.
 * DEFAULT mode: READ ONLY; no wallet file read, no signatures, no sends.
 * Each mutating step requires: --step <name> --confirm-devnet
 * NEVER run on mainnet; rejects any RPC with a non-Devnet genesis.
 * This script performs experimental coursework actions with Devnet test assets ONLY.
 */
import {createHash} from 'node:crypto';
import {readFile,writeFile,mkdir,open} from 'node:fs/promises';
import {homedir} from 'node:os';
import {dirname,join} from 'node:path';
import {
  Connection,PublicKey,Keypair,ComputeBudgetProgram,TransactionInstruction,
  TransactionMessage,VersionedTransaction,SYSVAR_RENT_PUBKEY,SystemProgram,LAMPORTS_PER_SOL,
} from '@solana/web3.js';
import {
  getAccount,getAssociatedTokenAddressSync,ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID,
} from '@solana/spl-token';
const ARGS=process.argv.slice(2);
const usage='node scripts/week13-devnet-cycle.mjs [--step status|initialize-guard|swap-to-tvb|open|collect|decrease|close|swap-back|sync] [--confirm-devnet]';
let step='status',confirm=false;
for(let n=0;n<ARGS.length;n++){
  if(ARGS[n]==='--step' && n+1<ARGS.length)step=ARGS[++n];
  else if(ARGS[n]==='--confirm-devnet')confirm=true;
  else throw Error('Unknown argument. '+usage);
}
const stages=new Set(['status','initialize-guard','swap-to-tvb','open','collect','decrease','close','swap-back','sync']);
if(!stages.has(step))throw Error('Unknown step '+step+'. '+usage);
if(step==='status' && confirm)throw Error('status is read-only: do not add --confirm-devnet');
if(step!=='status'&&!confirm)throw Error('STOP: Devnet mutation requires BOTH --step '+step+' --confirm-devnet');
const pk=x=>new PublicKey(x);
const known={
  program:'2BwR6nNXmBkfuzEc87uuoh62Rv1dNi58Nw4inVjbX4Wc',
  pool:'AivggrWKWfWiatkts38JJyMxDZ8C7t7mHqGdbSUpmyY5',
  clmm:'DRayAUgENGQBKVaX8owNhgzkEDyoHTGVEGHVJT1E9pfH',
  vault:'2fwHkVV1jbUGxDjLuujE1qVfzCLTexLmSELHEvugvEbK',
  admin:'97inEGwJC7sAbDnAgKNPyAQFdiboKpMBUgWLayRihH48',
  tva:'8KNgYgDPj7daWYgys7uz8neextzKamNV6ydPsh2NSWfm',
  tvb:'7R6eC8XnDyoGemLg6WcHpEKfBdFoUzKJwrwrHM2CBh59',
  reserveA:'Auz5zfXErfm8szCfqY2vut5Vn7AwSMPvY459BfhFWZAL',
  reserveB:'9t3bn5SjwTSNx77dhyot4ziHto6AeLAZCToBJNW6vbff',
};
const m=JSON.parse(await readFile('proof/week13-local-manifest.json','utf8'));
const idl=JSON.parse(await readFile('target/idl/simple_vault.json','utf8'));
for(const [k,v] of Object.entries(known))if(m[k]!==v)throw Error('STOP: manifest '+k+' differs from the trusted public address');
if(idl.address!==known.program)throw Error('STOP: local IDL address does not match our fixed Program ID');
const req=['swap_from_vault','sync_vault','initialize_position_guard','open_clmm_position','decrease_clmm_position','collect_clmm_fees','close_clmm_position'];
for(const name of req)if(!idl.instructions.some(x=>x.name===name))throw Error('STOP: local IDL missing '+name);
const rpc=process.env.DEVNET_RPC??'https://api.devnet.solana.com';
if(!rpc.startsWith('https://') && rpc!=='http://127.0.0.1:8899')throw Error('STOP: Devnet RPC must use HTTPS');
const conn=new Connection(rpc,'confirmed');
const genesis=await conn.getGenesisHash();
if(genesis!==m.genesis)throw Error('STOP: RPC genesis differs from Devnet manifest (no transactions)');
const PROGRAM=pk(m.program),CLMM=pk(m.clmm),POOL=pk(m.pool),VAULT=pk(m.vault),GUARD=pk(m.guard),ADMIN=pk(m.admin);
const TVA=pk(m.tva),TVB=pk(m.tvb),RA=pk(m.reserveA),RB=pk(m.reserveB),CONFIG=pk(m.config),OBS=pk(m.observation),POOL0=pk(m.pool0),POOL1=pk(m.pool1);
const METADATA=pk(m.metadata),MEMO=pk('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
const disc=(group,name)=>createHash('sha256').update(group+':'+name).digest().subarray(0,8);
const eq=(a,b,label)=>{if(!a.equals(b))throw Error(`STOP: ${label}: ${a} != ${b}`)};
const must=async(key,label)=>{const info=await conn.getAccountInfo(key,'confirmed');if(!info)throw Error(`STOP: ${label} account is missing: ${key}`);return info;};
const [programInfo,rayInfo,poolInfo,state]=await Promise.all([
  must(PROGRAM,'Ayla program'),must(CLMM,'Raydium program'),must(POOL,'pool'),must(VAULT,'VaultState')
]);
if(!programInfo.executable||!rayInfo.executable)throw Error('STOP: program is not executable');
eq(poolInfo.owner,CLMM,'Raydium pool owner');eq(state.owner,PROGRAM,'VaultState owner');
if(!state.data.subarray(0,8).equals(disc('account','VaultState'))||state.data.length<218)throw Error('STOP: unexpected VaultState layout');
if(!state.data.subarray(8,40).equals(ADMIN.toBuffer()))throw Error('STOP: unexpected Vault admin');
const guardPda=PublicKey.findProgramAddressSync([Buffer.from('position_guard'),VAULT.toBuffer()],PROGRAM)[0];
eq(guardPda,GUARD,'PositionGuard PDA');
const [balA,balB,guardInfo,sol]=await Promise.all([
  getAccount(conn,RA,'confirmed',TOKEN_PROGRAM_ID),getAccount(conn,RB,'confirmed',TOKEN_PROGRAM_ID),
  conn.getAccountInfo(GUARD,'confirmed'),conn.getBalance(ADMIN,'confirmed')
]);
eq(balA.owner,VAULT,'TVA reserve owner');eq(balB.owner,VAULT,'TVB reserve owner');
eq(balA.mint,TVA,'TVA mint');eq(balB.mint,TVB,'TVB mint');
const inMarket=state.data[216]===1;
const tokens=state.data.readBigUInt64LE(136);
let active=false,nftMint=null,personal=null;
if(guardInfo){
  eq(guardInfo.owner,PROGRAM,'PositionGuard owner');
  if(guardInfo.data.length<138||!guardInfo.data.subarray(0,8).equals(disc('account','PositionGuard')))throw Error('STOP: malformed PositionGuard');
  eq(pk(guardInfo.data.subarray(8,40)),VAULT,'PositionGuard.vault_state');
  eq(pk(guardInfo.data.subarray(40,72)),POOL,'PositionGuard.pool');
  active=guardInfo.data[136]===1;
  if(active){
    nftMint=pk(guardInfo.data.subarray(72,104));
    personal=pk(guardInfo.data.subarray(104,136));
    const derived=PublicKey.findProgramAddressSync([Buffer.from('position'),nftMint.toBuffer()],CLMM)[0];
    eq(derived,personal,'Guard position PDA');
  }
}
const loader=pk('BPFLoaderUpgradeab1e11111111111111111111111');
eq(programInfo.owner,loader,'Ayla upgradeable loader');
if(programInfo.data.readUInt32LE(0)!==2)throw Error('STOP: program loader state is not Program');
const programDataKey=pk(programInfo.data.subarray(4,36));
const programDataInfo=await must(programDataKey,'Ayla ProgramData');
if(programDataInfo.data.readUInt32LE(0)!==3)throw Error('STOP: programdata header invalid');
const deployedSlot=Number(programDataInfo.data.readBigUInt64LE(4));
const upgradeAuthority=programDataInfo.data[12]===1?pk(programDataInfo.data.subarray(13,45)):null;
if(!upgradeAuthority)throw Error('STOP: upgrade authority was removed');
eq(upgradeAuthority,ADMIN,'Devnet Upgrade Authority');
const OLD_SLOT=527637506;
const upgraded=deployedSlot>OLD_SLOT;
// Verifies the actual deployed ELF (excluding padded account space) matches the local StageC .so.
// Solana upgradeable ProgramData header occupies 45 bytes.
const elf=await readFile('target/deploy/simple_vault.so');
const deployedBytes=programDataInfo.data.subarray(45,45+elf.length);
const deployedMatchesLocal=deployedBytes.length===elf.length && deployedBytes.equals(elf);

const tickWidth=m.spacing*60;
const poolTick=poolInfo.data.readInt32LE(269);
const spacing=poolInfo.data.readUInt16LE(235);
if(spacing!==60 || poolTick<m.lower || poolTick>m.upper)throw Error('STOP: current pool tick left the tested position range');
const p0=pk(poolInfo.data.subarray(137,169));const p1=pk(poolInfo.data.subarray(169,201));
eq(p0,POOL0,'pool0');eq(p1,POOL1,'pool1');
eq(pk(poolInfo.data.subarray(9,41)),CONFIG,'config');eq(pk(poolInfo.data.subarray(201,233)),OBS,'observation');
const tickStart=t=>Math.floor(t/tickWidth)*tickWidth;
const tickArray=async start=>{
  const p=PublicKey.findProgramAddressSync([Buffer.from('tick_array'),POOL.toBuffer(),Buffer.from([...(function(){const b=Buffer.alloc(4);b.writeInt32BE(start);return b})()])],CLMM)[0];
  const inf=await must(p,'tick array '+start);
  eq(inf.owner,CLMM,'tick array owner');
  return p;
};
const ticks=new Map();
for(const n of new Set([tickStart(poolTick),tickStart(poolTick)-tickWidth,tickStart(m.lower),tickStart(m.upper)])){
  ticks.set(n,await tickArray(n));
}
const current=ticks.get(tickStart(poolTick)),prev=ticks.get(tickStart(poolTick)-tickWidth),tickLo=ticks.get(tickStart(m.lower)),tickHi=ticks.get(tickStart(m.upper));
const bitmapPda=PublicKey.findProgramAddressSync([Buffer.from('pool_tick_array_bitmap_extension'),POOL.toBuffer()],CLMM)[0];
const bitmap=await conn.getAccountInfo(bitmapPda,'confirmed') ? bitmapPda : null;
const fmt=v=>(Number(v)/1e6).toFixed(6);
console.log('\n=== AYLA WEEK 13 / DEVNET GUARDED CYCLE ===');
console.log('RPC:',rpc,'genesis:',genesis.slice(0,18)+'...');
console.log('Mode:',step==='status'?'READ ONLY':'SINGLE DEVNET TRANSACTION: '+step);
console.log('Upgrade slot:',deployedSlot,'StageC upgrade:',upgraded?'DETECTED':'NOT DEPLOYED');
console.log('Deployed ELF exactly matches local StageC .so:',deployedMatchesLocal?'YES':'NO (expected before deploy)');
console.log('Admin:',String(ADMIN),'balance SOL:',(sol/LAMPORTS_PER_SOL).toFixed(6));
console.log('Vault:',String(VAULT),'TVA:',fmt(balA.amount),'TVB:',fmt(balB.amount));
console.log('Vault in_market:',inMarket,'recorded_total:',fmt(tokens));
console.log('Guard:',guardInfo?(active?'ACTIVE '+nftMint:'INACTIVE'):'NOT CREATED');
console.log('Pool tick:',poolTick,'tick spacing:',spacing);
const next = !upgraded?'DEPLOY StageC FIRST':!guardInfo?'initialize-guard':!inMarket?'VAULT IDLE (may be already finished; do not repeat blindly)':active?'collect / decrease / close (depends on position liquidity)':balB.amount>0n?(balB.amount>=700000n?'open OR swap-back':'swap-back'):'sync';
console.log('Suggested next phase:',next);
if(step==='status'){
  console.log('READ ONLY — no wallet file read, no SOL or tokens spent.');
  console.log('To run a step: node scripts/week13-devnet-cycle.mjs --step <name> --confirm-devnet');
  process.exit(0);
}
if(!upgraded||!deployedMatchesLocal)throw Error('STOP: the deployed program is not the exact local StageC binary. Do not send.');
if(sol<50000000)throw Error('STOP: less than 0.05 SOL left for test fees');
const walletFile=process.env.ANCHOR_WALLET??join(homedir(),'.config/solana/id.json');
const wallet=Keypair.fromSecretKey(Uint8Array.from(JSON.parse(await readFile(walletFile,'utf8'))));
eq(wallet.publicKey,ADMIN,'wallet signer MUST be Vault admin');
const u64=v=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(BigInt(v));return b};
const i32=v=>{const b=Buffer.alloc(4);b.writeInt32LE(v);return b};
const u128=v=>{const b=Buffer.alloc(16);const n=BigInt(v);b.writeBigUInt64LE(n&((1n<<64n)-1n));b.writeBigUInt64LE(n>>64n,8);return b};
function instruction(name,args={},accounts={}){
 const definition=idl.instructions.find(x=>x.name===name);if(!definition)throw Error('IDL missing '+name);
 let data=Buffer.from(definition.discriminator??disc('global',name));
 if(name==='swap_from_vault')data=Buffer.concat([data,u64(args.amount),u64(args.min),Buffer.from([args.aToB?1:0])]);
 if(name==='open_clmm_position')data=Buffer.concat([data,i32(args.low),i32(args.high),i32(args.startLo),i32(args.startHi),u64(args.maxB),u64(args.maxA)]);
 if(name==='decrease_clmm_position')data=Buffer.concat([data,u128(args.liquidity),u64(args.minB),u64(args.minA)]);
 const keys=definition.accounts.map(a=>{
  const value=accounts[a.name]??a.address??(a.optional?PROGRAM:null);
  if(!value)throw Error('STOP: missing '+name+'.'+a.name);
  const key=pk(value);
  const missingOptional=a.optional&&key.equals(PROGRAM);
  return {pubkey:key,isSigner:Boolean(a.signer)&&!missingOptional,isWritable:Boolean(a.writable)&&!missingOptional};
 });
 return new TransactionInstruction({programId:PROGRAM,keys,data});
}
function swap(aToB,amount,min){return instruction('swap_from_vault',{amount,min,aToB},{
 vault_state:VAULT,vault_token_account_a:RA,vault_token_account_b:RB,mint_a:TVA,mint_b:TVB,
 admin:ADMIN,clmm_program:CLMM,pool_state:POOL,amm_config:CONFIG,observation_state:OBS,
 pool_input_vault:aToB?POOL1:POOL0,pool_output_vault:aToB?POOL0:POOL1,
 token_program:TOKEN_PROGRAM_ID,token_program_2022:TOKEN_2022_PROGRAM_ID,memo_program:MEMO,
 tick_array_0:current,tick_array_1:aToB?PROGRAM:prev,tick_array_2:PROGRAM,
 tick_array_bitmap_extension:bitmap??PROGRAM,
});}
const sync=()=>instruction('sync_vault',{}, {
 vault_state:VAULT,position_guard:GUARD,vault_token_account_a:RA,vault_token_account_b:RB,
 mint_a:TVA,mint_b:TVB,admin:ADMIN,asset_program:TOKEN_PROGRAM_ID,
});
const proofFile='proof/week13-devnet-steps.json';
const evidence=async (label,sig,extra={})=>{
  await mkdir('proof',{recursive:true});
  let existing={network:'devnet',program:known.program,pool:known.pool,steps:[]};
  try{existing=JSON.parse(await readFile(proofFile,'utf8'));}catch{};
  existing.steps.push({label,signature:sig,explorer:'https://explorer.solana.com/tx/'+sig+'?cluster=devnet',...extra});
  await writeFile(proofFile,JSON.stringify(existing,null,2)+'\n');
};
function txInstructions(ixs,blockhash){
 const msg=new TransactionMessage({payerKey:ADMIN,recentBlockhash:blockhash,instructions:[
  ComputeBudgetProgram.setComputeUnitLimit({units:1_200_000}), ...ixs
 ]}).compileToV0Message();
 const tx=new VersionedTransaction(msg);
 if(tx.serialize().length>1232)throw Error('STOP: transaction exceeds Solana size limit');
 return tx;
}
const simulation=async (ixs,withReserves=false)=>{
 const {blockhash}=await conn.getLatestBlockhash('confirmed');
 const tx=txInstructions(ixs,blockhash);
 const opts={sigVerify:false,replaceRecentBlockhash:true,commitment:'confirmed'};
 if(withReserves)opts.accounts={addresses:[String(RA),String(RB)],encoding:'base64'};
 const res=await conn.simulateTransaction(tx,opts);
 if(res.value.err){
   console.error('SIMULATION ERROR:',JSON.stringify(res.value.err));
   console.error((res.value.logs??[]).slice(-30).join('\n'));
   throw Error('STOP: simulation failed. No transaction sent. Do not retry blindly.');
 }
 const amounts=[];
 if(withReserves){
  for(const a of res.value.accounts??[]){
   if(!a?.data?.[0])throw Error('STOP: RPC returned no post-simulation token account');
   amounts.push(Buffer.from(a.data[0],'base64').readBigUInt64LE(64));
  }
  if(amounts.length!==2)throw Error('STOP: unexpected simulated account count');
 }
 return {units:res.value.unitsConsumed,amounts};
};
const send=async(label,ixs,signers=[])=>{
 const estimate=await simulation(ixs);
 const {blockhash,lastValidBlockHeight}=await conn.getLatestBlockhash('confirmed');
 const tx=txInstructions(ixs,blockhash);
 tx.sign([wallet,...signers]);
 const signature=await conn.sendRawTransaction(tx.serialize(),{skipPreflight:false,preflightCommitment:'confirmed',maxRetries:2});
 console.log('SUBMITTED:',signature,'units (simulation):',estimate.units);
 console.log('EXPLORER: https://explorer.solana.com/tx/'+signature+'?cluster=devnet');
 const result=await conn.confirmTransaction({signature,blockhash,lastValidBlockHeight},'confirmed');
 if(result.value.err)throw Error('STOP: submitted tx failed: '+JSON.stringify(result.value.err)+' sig='+signature);
 await evidence(label,signature);
 console.log('CONFIRMED DEVNET:',label);
 console.log('Run status before the next phase: node scripts/week13-devnet-cycle.mjs');
};
async function simulatedMinimum(ixs,minFactory,index,before,requireMin=1n){
 const result=await simulation(ixs,true);
 const delta=result.amounts[index]-before;
 if(delta<requireMin)throw Error('STOP: simulated output too low: '+delta+' expected at least '+requireMin);
 const minimum=delta*98n/100n;
 return minFactory(minimum===0n?1n:minimum);
}
const bounds={lower:m.lower,upper:m.upper,startLo:tickStart(m.lower),startHi:tickStart(m.upper)};
const nftAtaFor=x=>getAssociatedTokenAddressSync(x,VAULT,true,TOKEN_PROGRAM_ID,ASSOCIATED_TOKEN_PROGRAM_ID);
const positionFor=x=>PublicKey.findProgramAddressSync([Buffer.from('position'),x.toBuffer()],CLMM)[0];
const protocol=PublicKey.findProgramAddressSync([
 Buffer.from('position'),POOL.toBuffer(),Buffer.from(i32(m.lower)).reverse(),Buffer.from(i32(m.upper)).reverse()
],CLMM)[0];
function positionAccounts(mint,position){return {
 vault_state:VAULT,position_guard:GUARD,admin:ADMIN,position_nft_account:nftAtaFor(mint),
 personal_position:position,pool_state:POOL,protocol_position:protocol,pool_token_vault_0:POOL0,pool_token_vault_1:POOL1,
 tick_array_lower:tickLo,tick_array_upper:tickHi,vault_token_account_b:RB,vault_token_account_a:RA,
 mint_a:TVA,mint_b:TVB,token_program:TOKEN_PROGRAM_ID,token_program_2022:TOKEN_2022_PROGRAM_ID,
 memo_program:MEMO,clmm_program:CLMM,
};}
const requireActive=()=>{if(!active||!nftMint||!personal)throw Error('STOP: no active NFT position in PositionGuard');};
const positionLiquidity=async()=>{
 requireActive();
 const pos=await must(personal,'Raydium personal position');eq(pos.owner,CLMM,'position owner');
 if(pos.data.length<97)throw Error('STOP: personal position account too small');
 return pos.data.readBigUInt64LE(81)+(pos.data.readBigUInt64LE(89)<<64n);
};
switch(step){
 case 'initialize-guard':{
  if(guardInfo)throw Error('STOP: PositionGuard already initialized (skip this stage)');
  if(inMarket||balB.amount!==0n)throw Error('STOP: Vault must be idle for initial guard creation');
  await send('initialize-guard',[instruction('initialize_position_guard',{}, {
    vault_state:VAULT,position_guard:GUARD,admin:ADMIN,system_program:SystemProgram.programId
  })]);break;
 }
 case 'swap-to-tvb':{
  if(!guardInfo||active||inMarket||balB.amount!==0n||balA.amount<2_000_000n)throw Error('STOP: unexpected state before swap-to-tvb');
  const build=min=>[swap(true,1_000_000n,min)];
  const ixs=await simulatedMinimum(build(1n),build,1,balB.amount,950_000n);
  await send('swap-to-tvb',ixs);break;
 }
 case 'open':{
  if(!guardInfo||active||!inMarket||balB.amount<700_000n||balA.amount<250_000n)throw Error('STOP: Vault not ready to open CLMM');
  const nftPath=join(homedir(),'.config/ayla-vault/week13-devnet-nft-mint-keypair.json');
  let nft;
  try{nft=Keypair.fromSecretKey(Uint8Array.from(JSON.parse(await readFile(nftPath,'utf8'))));}
  catch(e){
    if(e.code!=='ENOENT')throw Error('STOP: NFT key file exists but could not be read: '+e.message);
    nft=Keypair.generate();
    await mkdir(dirname(nftPath),{recursive:true,mode:0o700});
    const file=await open(nftPath,'wx',0o600);
    try{await file.writeFile(JSON.stringify([...nft.secretKey]));}finally{await file.close();}
    console.log('NFT mint keypair saved LOCALLY (DO NOT UPLOAD):',nftPath);
  }
  const nftMintNew=nft.publicKey;
  const existing=await conn.getAccountInfo(nftMintNew,'confirmed');
  if(existing)throw Error('STOP: candidate NFT mint already exists on Devnet; inspect guard before resending');
  const [metadataPda]=PublicKey.findProgramAddressSync([Buffer.from('metadata'),METADATA.toBuffer(),nftMintNew.toBuffer()],METADATA);
  const accounts={...positionAccounts(nftMintNew,positionFor(nftMintNew)),
    position_nft_mint:nftMintNew,metadata_account:metadataPda,rent:SYSVAR_RENT_PUBKEY,
    system_program:SystemProgram.programId,associated_token_program:ASSOCIATED_TOKEN_PROGRAM_ID,metadata_program:METADATA
  };
  const ix=instruction('open_clmm_position',{
    low:bounds.lower,high:bounds.upper,startLo:bounds.startLo,startHi:bounds.startHi,
    maxB:700_000n,maxA:250_000n
  },accounts);
  const signature=await send('open',[ix],[nft]);
  const positionPublic={network:'devnet',signature,nftMint:String(nftMintNew),personalPosition:String(positionFor(nftMintNew)),nftOwner:String(VAULT)};
  await mkdir('proof',{recursive:true});
  await writeFile('proof/week13-devnet-position.json',JSON.stringify(positionPublic,null,2)+'\n');
  console.log('Opened NFT public mint:',String(nftMintNew),'personal position:',String(positionFor(nftMintNew)));
  break;
 }
 case 'collect':{
  requireActive();if(!inMarket)throw Error('STOP: active CLMM position but Vault not in_market');
  await send('collect',[instruction('collect_clmm_fees',{},positionAccounts(nftMint,personal))]);break;
 }
 case 'decrease':{
  requireActive();if(!inMarket)throw Error('STOP: active CLMM position but Vault not in_market');
  const liq=await positionLiquidity();if(liq===0n)throw Error('STOP: liquidity already zero; skip decrease and close');
  const build=(minB,minA)=>[instruction('decrease_clmm_position',{
    liquidity:liq,minB,minA
  },positionAccounts(nftMint,personal))];
  const res=await simulation(build(1n,1n),true);
  const deltaA=res.amounts[0]-balA.amount,deltaB=res.amounts[1]-balB.amount;
  if(deltaA<=0n||deltaB<=0n)throw Error('STOP: simulated decrease does not return both assets; inspect pool position');
  const minA=deltaA*98n/100n,minB=deltaB*98n/100n;
  console.log('Simulated return: TVA',fmt(deltaA),'TVB',fmt(deltaB));
  await send('decrease',build(minB||1n,minA||1n));break;
 }
 case 'close':{
  requireActive();if(!inMarket)throw Error('STOP: active position while Vault not in_market');
  const liq=await positionLiquidity();if(liq!==0n)throw Error('STOP: position liquidity still positive; decrease first');
  await send('close',[instruction('close_clmm_position',{}, {
    vault_state:VAULT,position_guard:GUARD,admin:ADMIN,
    position_nft_mint:nftMint,position_nft_account:nftAtaFor(nftMint),personal_position:personal,
    system_program:SystemProgram.programId,token_program:TOKEN_PROGRAM_ID,clmm_program:CLMM,
  })]);break;
 }
 case 'swap-back':{
  if(!guardInfo||active||!inMarket)throw Error('STOP: guard must be closed, Vault in_market for swap-back');
  if(balB.amount===0n){console.log('SKIP swap-back: no TVB remains; proceed to sync.');break;}
  const build=min=>[swap(false,0xffffffffffffffffn,min)];
  const ixs=await simulatedMinimum(build(1n),build,0,balA.amount,1n);
  await send('swap-back',ixs);break;
 }
 case 'sync':{
  if(!guardInfo||active||!inMarket||balB.amount!==0n)throw Error('STOP: cannot sync until all CLMM positions are closed and TVB=0');
  await send('sync',[sync()]);break;
 }
}
