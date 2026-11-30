import { Buffer } from 'buffer';
import {
  Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, TransactionInstruction,
} from '@solana/web3.js';
import {
  ASSOCIATED_TOKEN_PROGRAM_ID, ExtensionType, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction, createInitializeMetadataPointerInstruction,
  createInitializeMintInstruction, createMintToCheckedInstruction, getAssociatedTokenAddressSync,
  getMintLen, getTokenMetadata, unpackAccount, unpackMint,
} from '@solana/spl-token';
import { createInitializeInstruction, pack } from '@solana/spl-token-metadata';
import bs58 from 'bs58';
import { bytes, formatUnits, units } from './amounts.js';
import { DISCRIMINATORS } from './discriminators.js';

export const DEVNET_RPC = 'https://api.devnet.solana.com';
export const CIRCLE_DEVNET_USDC = new PublicKey('4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU');
export const DEVNET_GENESIS = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
export const MEMO = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
export const CLMM = new PublicKey('DRayAUgENGQBKVaX8owNhgzkEDyoHTGVEGHVJT1E9pfH');
export const DEMO_DECIMALS = 6;
export const AYLA_TVA = new PublicKey('8KNgYgDPj7daWYgys7uz8neextzKamNV6ydPsh2NSWfm');
export const AYLA_TVB = new PublicKey('7R6eC8XnDyoGemLg6WcHpEKfBdFoUzKJwrwrHM2CBh59');
export const AYLA_POOL = new PublicKey('AivggrWKWfWiatkts38JJyMxDZ8C7t7mHqGdbSUpmyY5');
export const explorer = (type, id) => `https://explorer.solana.com/${type}/${id}?cluster=devnet`;
export const short = (key, count = 5) => key ? `${String(key).slice(0, count)}…${String(key).slice(-count)}` : '—';
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

export function connection(endpoint = DEVNET_RPC) {
  return new Connection(endpoint, {
    commitment: 'confirmed',
    disableRetryOnRateLimit: true,
    fetch: globalThis.fetch.bind(globalThis),
  });
}

export async function assertDevnet(conn) {
  if (await conn.getGenesisHash() !== DEVNET_GENESIS) throw new Error('Для операций Ayla выберите Solana Devnet.');
}

export function publicKey(value, name = 'Адрес') {
  try { return new PublicKey(value); }
  catch { throw new Error(`${name}: вставьте действительный публичный адрес Solana.`); }
}

export function signatureBytes(value) {
  if (bs58.decode(value).length !== 64) throw new Error('Нужна подпись транзакции Solana из Explorer.');
  return value;
}

export const u64 = (value) => {
  const out = Buffer.alloc(8);
  out.writeBigUInt64LE(BigInt(value));
  return out;
};

function str(value) {
  const data = Buffer.from(value);
  const header = Buffer.alloc(4);
  header.writeUInt32LE(data.length);
  return Buffer.concat([header, data]);
}

const pda = (program, label, ...seeds) =>
  PublicKey.findProgramAddressSync([Buffer.from(label), ...seeds], program)[0];
export const profileAddress = (program, owner) => pda(program, 'profile', owner.toBuffer());
export const memberAddress = (program, vault, owner) => pda(program, 'user_card', vault.toBuffer(), owner.toBuffer());
export const receiptAddress = (program, sender, nonce) => pda(program, 'payment', sender.toBuffer(), u64(nonce));
export const vaultAddresses = (program, asset) => ({
  state: pda(program, 'vault', asset.toBuffer()),
  reserve: pda(program, 'vault_tokens', asset.toBuffer()),
  shares: pda(program, 'share_mint', asset.toBuffer()),
});

const meta = (pubkey, isWritable = false, isSigner = false) => ({ pubkey, isSigner, isWritable });
const system = meta(SystemProgram.programId);

function instruction(programId, name, keys, ...fields) {
  return new TransactionInstruction({
    programId, keys, data: Buffer.concat([Buffer.from(DISCRIMINATORS[name]), ...fields]),
  });
}

function ata(mint, owner, tokenProgram) {
  return getAssociatedTokenAddressSync(mint, owner, true, tokenProgram, ASSOCIATED_TOKEN_PROGRAM_ID);
}

function ensureAta(payer, mint, owner, tokenProgram) {
  const address = ata(mint, owner, tokenProgram);
  return [address, createAssociatedTokenAccountIdempotentInstruction(payer, address, owner, mint, tokenProgram)];
}

export function profileIx(program, owner, alias) {
  const address = meta(profileAddress(program, owner), true);
  return alias == null
    ? instruction(program, 'increment_counter', [address, meta(owner, false, true)])
    : instruction(program, 'create_profile', [address, meta(owner, true, true), system], str(bytes(alias, 32, 'Имя')));
}

export function initVaultIxs(program, owner, mint, tokenProgram) {
  const { state, reserve, shares } = vaultAddresses(program, mint);
  const payer = meta(owner, true, true);
  return [
    instruction(program, 'initialize_vault', [meta(state, true), meta(mint), payer, meta(tokenProgram), system]),
    instruction(program, 'initialize_reserve', [
      meta(state), meta(reserve, true), meta(mint), payer, meta(tokenProgram), system,
    ]),
    instruction(program, 'initialize_share_mint', [
      meta(state), meta(shares, true), meta(mint), payer, meta(TOKEN_PROGRAM_ID), system,
    ]),
  ];
}

export function createUserCardIx(program, owner, mint) {
  const { state } = vaultAddresses(program, mint);
  return instruction(program, 'create_user_card', [
    meta(memberAddress(program, state, owner), true), meta(state), meta(owner, true, true), system,
  ]);
}

export function vaultIxs(program, owner, mint, tokenProgram, action, amount) {
  const { state, reserve, shares } = vaultAddresses(program, mint);
  const [baseAta, openBase] = ensureAta(owner, mint, owner, tokenProgram);
  const [shareAta, openShare] = ensureAta(owner, shares, owner, TOKEN_PROGRAM_ID);
  return [openBase, openShare, instruction(program, action, [
    meta(state, true), meta(reserve, true), meta(shares, true), meta(baseAta, true),
    meta(shareAta, true), meta(mint), meta(owner, false, true),
    meta(tokenProgram), meta(TOKEN_PROGRAM_ID), meta(memberAddress(program, state, owner), true),
  ], u64(amount))];
}

export function paymentIxs(program, sender, recipient, mint, tokenProgram, amount, reference, nonce) {
  if (sender.equals(recipient)) throw new Error('Получатель должен отличаться от отправителя.');
  const [from, ensureFrom] = ensureAta(sender, mint, sender, tokenProgram);
  const [to, ensureTo] = ensureAta(sender, mint, recipient, tokenProgram);
  const receipt = receiptAddress(program, sender, nonce);
  return {
    receipt, instructions: [ensureFrom, ensureTo, instruction(program, 'pay', [
      meta(receipt, true), meta(sender, true, true), meta(recipient), meta(mint),
      meta(from, true), meta(to, true), meta(tokenProgram), meta(MEMO), system,
    ], u64(nonce), u64(amount), str(bytes(reference, 40, 'Номер счёта')))],
  };
}

export function newNonce() { return Buffer.from(crypto.getRandomValues(new Uint8Array(8))).readBigUInt64LE(); }

export async function makeDemoMint(conn, owner, settings = {}) {
  const {
    name = 'Ayla Test Tenge', symbol = 'tKZT', amount = 20n,
    decimals = DEMO_DECIMALS, legacy = false, freezeAuthority = null,
  } = settings;
  const mint = Keypair.generate();
  const tokenProgram = legacy ? TOKEN_PROGRAM_ID : TOKEN_2022_PROGRAM_ID;
  const [account, openAta] = ensureAta(owner, mint.publicKey, owner, tokenProgram);
  const data = { mint: mint.publicKey, updateAuthority: owner, name, symbol, uri: '', additionalMetadata: [] };
  const mintLength = getMintLen(legacy ? [] : [ExtensionType.MetadataPointer]);
  const fullLength = mintLength + (legacy ? 0 : 4 + pack(data).length);
  const rent = await conn.getMinimumBalanceForRentExemption(fullLength);
  const instructions = [SystemProgram.createAccount({
    fromPubkey: owner, newAccountPubkey: mint.publicKey, space: mintLength, lamports: rent,
    programId: tokenProgram,
  })];
  if (!legacy) instructions.push(
    createInitializeMetadataPointerInstruction(mint.publicKey, null, mint.publicKey, tokenProgram),
  );
  instructions.push(createInitializeMintInstruction(mint.publicKey, decimals, owner, freezeAuthority, tokenProgram));
  if (!legacy) instructions.push(createInitializeInstruction({
    programId: tokenProgram, metadata: mint.publicKey, updateAuthority: owner, mint: mint.publicKey,
    mintAuthority: owner, name, symbol, uri: '',
  }));
  instructions.push(openAta, createMintToCheckedInstruction(
    mint.publicKey, account, owner, amount * 10n ** BigInt(decimals), decimals, [], tokenProgram,
  ));
  return { mint, instructions, tokenProgram };
}

export async function getAsset(conn, mint) {
  const account = await conn.getAccountInfo(mint);
  const owner = account?.owner;
  if (!owner?.equals(TOKEN_PROGRAM_ID) && !owner?.equals(TOKEN_2022_PROGRAM_ID)) {
    throw new Error('Mint SPL не найден в Devnet.');
  }
  const data = unpackMint(mint, account, owner);
  const metadata = owner.equals(TOKEN_2022_PROGRAM_ID)
    ? await getTokenMetadata(conn, mint).catch(() => null) : null;
  if (mint.equals(CIRCLE_DEVNET_USDC)) {
    return { mint, owner, decimals: data.decimals, symbol: 'USDC', name: 'Devnet USDC' };
  }
  if (mint.equals(AYLA_TVA)) return { mint, owner, decimals: data.decimals, symbol: 'TVA', name: 'Ayla Test Token A' };
  if (mint.equals(AYLA_TVB)) return { mint, owner, decimals: data.decimals, symbol: 'TVB', name: 'Ayla Test Token B' };
  return { mint, owner, decimals: data.decimals, symbol: metadata?.symbol || 'SPL', name: metadata?.name || 'SPL Token' };
}

// The Stage C VaultState account has a fixed binary layout. Parse only after
// verifying both its owner and its Anchor discriminator. Never guess state from
// the token balance alone: in_market gates withdrawals while Raydium is active.
export function decodeVaultState(info, program) {
  const b = info?.data;
  if (!info || !info.owner.equals(program) || !b || b.length < 218 ||
      !b.subarray(0, 8).equals(Buffer.from(DISCRIMINATORS.VaultState))) {
    throw new Error('VaultState не принадлежит выбранной программе или имеет неизвестный формат.');
  }
  return {
    admin: new PublicKey(b.subarray(8, 40)).toBase58(),
    tokenMint: new PublicKey(b.subarray(40, 72)),
    reserveKey: new PublicKey(b.subarray(72, 104)),
    sharesKey: new PublicKey(b.subarray(104, 136)),
    recordedTokens: b.readBigUInt64LE(136),
    recordedShares: b.readBigUInt64LE(144),
    tokenMintB: new PublicKey(b.subarray(152, 184)),
    reserveBKey: new PublicKey(b.subarray(184, 216)),
    inMarket: b[216] !== 0,
    bump: b[217],
  };
}

export function decodePositionGuard(info, program, expectedVault) {
  if (!info) return { exists: false, active: false, nftMint: null };
  const b = info.data;
  if (!info.owner.equals(program) || b.length < 138 ||
      !b.subarray(0, 8).equals(Buffer.from(DISCRIMINATORS.PositionGuard)) ||
      !new PublicKey(b.subarray(8, 40)).equals(expectedVault)) {
    throw new Error('PositionGuard не принадлежит Vault или имеет неверный формат.');
  }
  const nft = new PublicKey(b.subarray(72, 104));
  return { exists: true, active: b[136] !== 0,
    nftMint: nft.equals(PublicKey.default) ? null : nft.toBase58(),
    pool: new PublicKey(b.subarray(40, 72)).toBase58() };
}

export async function liveBalances(conn, owner, program, mint) {
  const [sol, inventory, inventory2022] = await Promise.all([
    owner ? conn.getBalance(owner) : null,
    owner ? conn.getParsedTokenAccountsByOwner(owner, { programId: TOKEN_PROGRAM_ID }).then(r => r.value) : [],
    owner ? conn.getParsedTokenAccountsByOwner(owner, { programId: TOKEN_2022_PROGRAM_ID }).then(r => r.value) : [],
  ]);
  const tokens = [...inventory, ...inventory2022].map(({ pubkey, account }) => ({
    address: String(pubkey), mint: account.data.parsed.info.mint, ...account.data.parsed.info.tokenAmount,
  }));
  if (!mint) return { sol, tokens };
  const asset = await getAsset(conn, mint);
  const ownerAta = owner ? ata(mint, owner, asset.owner) : null;
  const ownerAsset = tokens.find(t => t.address === String(ownerAta));
  const base = { sol, tokens, asset, wallet: owner ? BigInt(ownerAsset?.amount ?? '0') : null };
  if (!program) return base;

  const { state, reserve, shares } = vaultAddresses(program, mint);
  const guardKey = pda(program, 'position_guard', state.toBuffer());
  const [stateInfo, reserveInfo, sharesInfo, guardInfo] = await conn.getMultipleAccountsInfo([
    state, reserve, shares, guardKey,
  ]);
  if (!stateInfo) return { ...base, vault: null };
  const parsed = decodeVaultState(stateInfo, program);
  if (!parsed.tokenMint.equals(mint) || !parsed.reserveKey.equals(reserve) || !parsed.sharesKey.equals(shares)) {
    throw new Error('Vault PDA не соответствует указанным mint или резервам.');
  }
  if (!reserveInfo || !sharesInfo) throw new Error('У Vault отсутствует резерв или SHARE Mint.');
  const reserveAmount = unpackAccount(reserve, reserveInfo, asset.owner).amount;
  const supply = unpackMint(shares, sharesInfo, TOKEN_PROGRAM_ID).supply;
  const zero = PublicKey.default;
  let reserveB = 0n;
  let tokenB = null;
  if (!parsed.tokenMintB.equals(zero)) {
    tokenB = parsed.tokenMintB.toBase58();
    if (parsed.reserveBKey.equals(zero)) throw new Error('Не назначен резерв Token B.');
    const bInfo = await conn.getAccountInfo(parsed.reserveBKey);
    if (!bInfo) throw new Error('Резерв Token B не найден.');
    reserveB = unpackAccount(parsed.reserveBKey, bInfo, TOKEN_PROGRAM_ID).amount;
  }
  const guard = decodePositionGuard(guardInfo, program, state);
  const ownerShares = owner ? tokens.find(t => t.address === String(ata(shares, owner, TOKEN_PROGRAM_ID))) : null;
  return {
    ...base,
    vault: state.toBase58(), reserve: reserveAmount, reserveB, tokenB,
    supply, recordedTokens: parsed.recordedTokens, recordedShares: parsed.recordedShares,
    inMarket: parsed.inMarket, admin: parsed.admin,
    guardAddress: guardKey.toBase58(), guardExists: guard.exists,
    guardActive: guard.active, positionNft: guard.nftMint,
    poolAddress: guard.pool || AYLA_POOL.toBase58(),
    shares: owner ? BigInt(ownerShares?.amount ?? '0') : null,
    shareMint: shares.toBase58(),
  };
}

export async function readProfile(conn, program, owner) {
  const address = profileAddress(program, owner);
  const info = await conn.getAccountInfo(address);
  if (!info) return { address, exists: false };
  const b = info.data;
  if (!info.owner.equals(program) || b.length < 52
      || !b.subarray(0, 8).equals(Buffer.from(DISCRIMINATORS.Profile))) throw new Error('Неверный профиль.');
  return { address, exists: true, counter: b.readBigUInt64LE(40), alias: b.subarray(52, 52 + b.readUInt32LE(48)).toString('utf8') };
}

export async function readMemberCard(conn, program, owner, mint) {
  if (!program || !owner || !mint) return { exists: false };
  const { state } = vaultAddresses(program, mint);
  const address = memberAddress(program, state, owner);
  const info = await conn.getAccountInfo(address);
  if (!info) return { address, exists: false };
  const b = info.data;
  if (!info.owner.equals(program) || b.length < 89 ||
      !b.subarray(0, 8).equals(Buffer.from(DISCRIMINATORS.UserCard))) throw new Error('Некорректная Vault UserCard.');
  const ownerStored = new PublicKey(b.subarray(40, 72));
  const vaultStored = new PublicKey(b.subarray(8, 40));
  if (!ownerStored.equals(owner) || !vaultStored.equals(state)) throw new Error('Vault Member Card не совпадает с адресами.');
  return { exists: true, address, deposited: b.readBigUInt64LE(72), shares: b.readBigUInt64LE(80) };
}

export async function readReceipt(conn, program, address) {
  const info = await conn.getAccountInfo(address);
  if (!info) throw new Error('Квитанция не найдена в Devnet.');
  const b = info.data;
  if (!info.owner.equals(program) || b.length < 132
      || !b.subarray(0, 8).equals(Buffer.from(DISCRIMINATORS.Receipt))) throw new Error('Неверный аккаунт квитанции.');
  return {
    sender: String(new PublicKey(b.subarray(8, 40))), recipient: String(new PublicKey(b.subarray(40, 72))),
    mint: String(new PublicKey(b.subarray(72, 104))), amount: b.readBigUInt64LE(104), nonce: b.readBigUInt64LE(112),
    timestamp: Number(b.readBigInt64LE(120)), reference: b.subarray(132, 132 + b.readUInt32LE(128)).toString('utf8'),
  };
}

export async function summarizeTransaction(conn, id) {
  const tx = await conn.getParsedTransaction(signatureBytes(id), { maxSupportedTransactionVersion: 0 });
  if (!tx) throw new Error('Транзакция пока недоступна в Devnet. Проверьте подпись и повторите.');
  const { accountKeys, instructions } = tx.transaction.message;
  const mapIx = (ix) => ({
    program: ix.program || 'Solana Program', programId: String(ix.programId),
    type: ix.parsed?.type || (typeof ix.parsed === 'string' ? ix.parsed : 'Инструкция'),
    accounts: ix.accounts?.map(String) ?? [],
  });
  return {
    id, slot: tx.slot, ok: tx.meta?.err == null,
    fee: formatUnits(BigInt(tx.meta?.fee ?? 0), 9),
    accounts: accountKeys.map(({ pubkey, signer, writable }) => ({ key: String(pubkey), signer, writable })),
    outer: instructions.map(mapIx),
    inner: (tx.meta?.innerInstructions ?? []).flatMap(({ index, instructions: inner }) =>
      inner.map(ix => ({ ...mapIx(ix), index }))),
    logs: tx.meta?.logMessages ?? [],
  };
}

export async function confirmHttp(conn, signature, lastValidBlockHeight) {
  for (let i = 0; i < 32; i++) {
    const response = await conn.getSignatureStatuses([signature], { searchTransactionHistory: true });
    const status = response.value[0];
    if (status?.err) throw new Error(`Транзакция отклонена: ${JSON.stringify(status.err)}`);
    if (['confirmed', 'finalized'].includes(status?.confirmationStatus)) return signature;
    if (i % 5 === 4 && await conn.getBlockHeight() > lastValidBlockHeight) break;
    await sleep(1400);
  }
  const error = new Error(`Подтверждение пока не получено. Проверьте подпись в Explorer: ${signature}`);
  error.signature = signature;
  throw error;
}

export async function sendInstructions(conn, wallet, instructions, signers = []) {
  await assertDevnet(conn);
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed');
  const tx = new Transaction({
    feePayer: wallet.publicKey, blockhash, lastValidBlockHeight,
  }).add(...instructions);
  if (signers.length) tx.partialSign(...signers);
  const signed = await wallet.signTransaction(tx);
  const signature = await conn.sendRawTransaction(signed.serialize(), { maxRetries: 3, preflightCommitment: 'confirmed' });
  try { return await confirmHttp(conn, signature, lastValidBlockHeight); }
  catch (error) { error.signature = signature; throw error; }
}

export function solTransfer(owner, recipient, value) {
  if (owner.equals(recipient)) throw new Error('Укажите другой адрес получателя.');
  const amount = units(value, 9);
  if (amount > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Сумма перевода SOL слишком велика.');
  return SystemProgram.transfer({ fromPubkey: owner, toPubkey: recipient, lamports: Number(amount) });
}

export const SOL = LAMPORTS_PER_SOL;
