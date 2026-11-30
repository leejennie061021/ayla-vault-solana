/**
 * Ayla Vault — Week 12: create a NEW Devnet Vault for the existing TVA/TVB CLMM pool.
 * Default is read-only. --send submits initialization, pair configuration, and
 * one small educational deposit. Does NOT invoke Raydium swap.
 * Designed for the existing Ayla Vault codebase (Anchor 0.31.1).
 */
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import { Keypair, PublicKey, SystemProgram, TransactionInstruction } from '@solana/web3.js';
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from '@solana/spl-token';
import {
  assertDevnet, connection, createUserCardIx, initVaultIxs,
  sendInstructions, vaultAddresses,
} from '../src/chain.js';

const PROGRAM_ID = new PublicKey('2BwR6nNXmBkfuzEc87uuoh62Rv1dNi58Nw4inVjbX4Wc');
const TVA = new PublicKey('8KNgYgDPj7daWYgys7uz8neextzKamNV6ydPsh2NSWfm');
const TVB = new PublicKey('7R6eC8XnDyoGemLg6WcHpEKfBdFoUzKJwrwrHM2CBh59');
const POOL = new PublicKey('AivggrWKWfWiatkts38JJyMxDZ8C7t7mHqGdbSUpmyY5');
const EXPECTED_WALLET = new PublicKey('97inEGwJC7sAbDnAgKNPyAQFdiboKpMBUgWLayRihH48');
const UNIT = 1_000_000n;
const DEPOSIT = 10n * UNIT;
const sendMode = process.argv.includes('--send');
const conn = connection(process.env.DEVNET_RPC);
await assertDevnet(conn);

// The read-only preview never opens a private key file.
let wallet = { publicKey: EXPECTED_WALLET };
if (sendMode) {
  const walletPath = process.env.ANCHOR_WALLET ?? `${homedir()}/.config/solana/id.json`;
  const walletKeypair = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(await readFile(walletPath, 'utf8'))));
  if (!walletKeypair.publicKey.equals(EXPECTED_WALLET)) {
    throw new Error(`STOP: CLI wallet is ${walletKeypair.publicKey}, expected ${EXPECTED_WALLET}. Nothing sent.`);
  }
  wallet = {
    publicKey: walletKeypair.publicKey,
    signTransaction(tx) { tx.partialSign(walletKeypair); return tx; },
  };
}
const programAccount = await conn.getAccountInfo(PROGRAM_ID);
if (!programAccount?.executable) throw new Error('Program is not executable on Devnet.');
const [mintAAccount,mintBAccount,poolAccount] = await conn.getMultipleAccountsInfo([TVA,TVB,POOL]);
if (!mintAAccount?.owner.equals(TOKEN_PROGRAM_ID) || !mintBAccount?.owner.equals(TOKEN_PROGRAM_ID)) {
  throw new Error('TVA/TVB mint missing or is not classic SPL Token.');
}
if (!poolAccount) throw new Error('Raydium CLMM Pool missing.');
const { state, reserve, shares } = vaultAddresses(PROGRAM_ID, TVA);
const pairAccount = PublicKey.findProgramAddressSync([Buffer.from('vault_tokens_b'), TVA.toBuffer()],PROGRAM_ID)[0];
const userCard = PublicKey.findProgramAddressSync([Buffer.from('user_card'),state.toBuffer(),wallet.publicKey.toBuffer()],PROGRAM_ID)[0];
const ownedAta = getAssociatedTokenAddressSync(TVA,wallet.publicKey);

async function inspect() {
  const [stateInfo,reserveInfo,sharesInfo,pairInfo,cardInfo,ataInfo] = await conn.getMultipleAccountsInfo([
    state,reserve,shares,pairAccount,userCard,ownedAta,
  ]);
  if (stateInfo && !stateInfo.owner.equals(PROGRAM_ID)) throw new Error('STOP: existing VaultState has wrong owner');
  let reserveBalance = null, sharesSupply = null, walletTVA = null;
  if (reserveInfo) reserveBalance = BigInt((await conn.getTokenAccountBalance(reserve)).value.amount);
  if (sharesInfo) sharesSupply = BigInt((await conn.getTokenSupply(shares)).value.amount);
  if (ataInfo) walletTVA = BigInt((await conn.getTokenAccountBalance(ownedAta)).value.amount);
  console.log('\n=== AYLA / WEEK12 / TVA VAULT SETUP ===');
  console.log('Network: Devnet (genesis verified)');
  console.log('Mode:',sendMode?'SEND ON DEVNET':'READ ONLY (no changes)');
  console.log('Wallet:',wallet.publicKey.toBase58());
  console.log('Program:',PROGRAM_ID.toBase58());
  console.log('Raydium Pool:',POOL.toBase58());
  console.log('TOKEN_A TVA:',TVA.toBase58());
  console.log('TOKEN_B TVB:',TVB.toBase58());
  console.log('VaultState PDA:',state.toBase58(),stateInfo?'EXISTS':'NOT CREATED');
  console.log('Vault A Account:',reserve.toBase58(),reserveInfo?'EXISTS':'NOT CREATED');
  console.log('Share Mint:',shares.toBase58(),sharesInfo?'EXISTS':'NOT CREATED');
  console.log('Vault B Account:',pairAccount.toBase58(),pairInfo?'EXISTS':'NOT CREATED');
  console.log('UserCard:',userCard.toBase58(),cardInfo?'EXISTS':'NOT CREATED');
  console.log('Wallet TVA:',walletTVA == null?'ATA MISSING':String(walletTVA));
  console.log('Vault TVA balance:',reserveBalance==null?'N/A':String(reserveBalance));
  console.log('Share supply:',sharesSupply==null?'N/A':String(sharesSupply));
  return { stateInfo, reserveInfo, sharesInfo, pairInfo, cardInfo, ataInfo, walletTVA, reserveBalance, sharesSupply };
}
const initial = await inspect();
if (!sendMode) {
  console.log('\nPREVIEW OK — no tx sent, no SOL spent.');
  console.log('NEXT (only after reviewing): node scripts/week12-setup-tva-vault.mjs --send');
  process.exit(0);
}
if (initial.walletTVA === null || initial.walletTVA < DEPOSIT) {
  throw new Error('STOP: wallet has less than 10 TVA, or the TVA token account does not exist.');
}
const balance = await conn.getBalance(wallet.publicKey);
if (balance < 250_000_000) throw new Error('STOP: wallet has less than 0.25 test SOL for account rents.');
const urls = [];
async function send(label,ixs) {
  const tx = await sendInstructions(conn,wallet,ixs);
  const url = `https://explorer.solana.com/tx/${tx}?cluster=devnet`;
  console.log('CONFIRMED',label,url);
  urls.push({ label, signature:tx, url });
}
const init = initVaultIxs(PROGRAM_ID,wallet.publicKey,TVA,TOKEN_PROGRAM_ID);
if (!initial.stateInfo) await send('Initialize VaultState', [init[0]]);
if (!(await conn.getAccountInfo(reserve))) await send('Initialize Vault A Account', [init[1]]);
if (!(await conn.getAccountInfo(shares))) await send('Initialize SHARE Mint', [init[2]]);
if (!(await conn.getAccountInfo(userCard))) await send('Create UserCard PDA',[createUserCardIx(PROGRAM_ID,wallet.publicKey,TVA)]);

if (!(await conn.getAccountInfo(pairAccount))) {
  const discriminator = createHash('sha256').update('global:add_pair_token').digest().subarray(0,8);
  const instruction = new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      {pubkey:state,isWritable:true,isSigner:false},
      {pubkey:pairAccount,isWritable:true,isSigner:false},
      {pubkey:TVB,isWritable:false,isSigner:false},
      {pubkey:wallet.publicKey,isWritable:true,isSigner:true},
      {pubkey:TOKEN_PROGRAM_ID,isWritable:false,isSigner:false},
      {pubkey:SystemProgram.programId,isWritable:false,isSigner:false},
    ],
    data: discriminator,
  });
  await send('Add TVB account (Vault PDA authority)',[instruction]);
}
const balanceNow = BigInt((await conn.getTokenAccountBalance(reserve)).value.amount);
const shareNow = BigInt((await conn.getTokenSupply(shares)).value.amount);
if (balanceNow === 0n && shareNow === 0n) {
  // User and share ATAs are initialized idempotently by vaultIxs().
  const {vaultIxs} = await import('../src/chain.js');
  await send('Deposit 10 TVA → SHARE', vaultIxs(PROGRAM_ID,wallet.publicKey,TVA,TOKEN_PROGRAM_ID,'deposit',DEPOSIT));
} else {
  console.log('SKIPPED DEPOSIT: Vault is not empty; never deposit again automatically.');
}
await inspect();
await mkdir('proof',{recursive:true});
await writeFile('proof/week12-tva-vault-setup.json',JSON.stringify({
  program:PROGRAM_ID.toBase58(),pool:POOL.toBase58(),tokenA:TVA.toBase58(),tokenB:TVB.toBase58(),
  wallet:wallet.publicKey.toBase58(),vaultState:state.toBase58(),vaultTokenA:reserve.toBase58(),
  vaultTokenB:pairAccount.toBase58(),shareMint:shares.toBase58(),userCard:userCard.toBase58(),
  transactions:urls,
},null,2));
console.log('DONE. Public addresses and tx links saved to proof/week12-tva-vault-setup.json');
console.log('NO Raydium swap attempted.');
