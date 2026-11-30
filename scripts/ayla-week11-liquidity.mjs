/**
 * Ayla Vault · Week 11: bootstrap liquidity for an EXISTING Raydium CLMM Devnet pool.
 * Preview by default; actual transaction requires --send.
 * This adds a PERSONAL wallet position, not a Vault-PDA controlled position.
 * Run from the repo scripts/ folder (relative import ../src/chain.js).
 */
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { parseArgs } from 'node:util';
import { Keypair, PublicKey } from '@solana/web3.js';
import { getAccount, getAssociatedTokenAddressSync } from '@solana/spl-token';
// The installed Raydium SDK v2 build exposes a CommonJS entrypoint under Node ESM.
// Read its exports from the default namespace instead of named ESM imports.
import raydiumSdkModule from '@raydium-io/raydium-sdk-v2';
const raydiumSdk = raydiumSdkModule?.Raydium ? raydiumSdkModule : (raydiumSdkModule?.default ?? raydiumSdkModule);
const { Raydium, DEVNET_PROGRAM_ID, TxVersion } = raydiumSdk;
if (!Raydium || !DEVNET_PROGRAM_ID || !TxVersion) {
  throw new Error('Raydium SDK не предоставляет Raydium / DEVNET_PROGRAM_ID / TxVersion.');
}
import BN from 'bn.js';
import Decimal from 'decimal.js';
import { assertDevnet, connection, explorer } from '../src/chain.js';
import { getClmmPool } from '../src/raydium.js';

const DEFAULT_POOL = 'AivggrWKWfWiatkts38JJyMxDZ8C7t7mHqGdbSUpmyY5';
const { values: args } = parseArgs({
  options: {
    pool: { type: 'string', default: DEFAULT_POOL },
    rpc: { type: 'string' },
    wallet: { type: 'string' },
    send: { type: 'boolean', default: false },
  },
});
const poolId = new PublicKey(args.pool);
const conn = connection(args.rpc);
await assertDevnet(conn);
const pool = await getClmmPool(conn, poolId);
const raydiumProgram = DEVNET_PROGRAM_ID.CLMM_PROGRAM_ID;
const poolAccount = await conn.getAccountInfo(poolId);
if (!poolAccount?.owner.equals(raydiumProgram)) throw new Error('Это не Raydium CLMM Devnet Program.');

// For this particular 1:1 educational pool, use a balanced price range.
// Pool SDK uses mintA/mintB address order (not TVA/TVB labels).
const lowerPrice = new Decimal('0.8');
const upperPrice = new Decimal('1.25');
const keyPath = args.wallet ?? process.env.ANCHOR_WALLET ?? `${homedir()}/.config/solana/id.json`;
const signer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(await readFile(keyPath, 'utf8'))));
const raydium = await Raydium.load({
  owner: signer,
  connection: conn,
  cluster: 'devnet',
  disableFeatureCheck: true,
  disableLoadToken: true,
  blockhashCommitment: 'confirmed',
});
const { poolInfo, poolKeys } = await raydium.clmm.getPoolInfoFromRpc(poolId.toBase58());
if (!new PublicKey(poolInfo.programId).equals(raydiumProgram)) throw new Error('Неверный CLMM Program ID.');
if (poolInfo.mintA.address !== pool.mintA || poolInfo.mintB.address !== pool.mintB) {
  throw new Error('Mint-пара в SDK и on-chain не совпадает.');
}
const spacing = Number(poolInfo.config.tickSpacing);
if (spacing !== 60) throw new Error(`Неверный tick spacing: ${spacing} вместо 60.`);
// In this educational pool BOTH token mints use 6 decimals. A tick changes
// the raw reserve price by 1.0001. Align down/up to tickSpacing=60 to cover
// the desired human-price range. No dependency on unavailable TickUtil.
if (Number(poolInfo.mintA.decimals) !== 6 || Number(poolInfo.mintB.decimals) !== 6) {
  throw new Error('Этот учебный расчёт поддерживает только пару с 6 decimals у обоих токенов.');
}
const lnTick = Math.log(1.0001);
const lowerTick = Math.floor(Math.log(lowerPrice.toNumber()) / lnTick / spacing) * spacing;
const upperTick = Math.ceil(Math.log(upperPrice.toNumber()) / lnTick / spacing) * spacing;
if (!(lowerTick < 0 && upperTick > 0 && lowerTick < upperTick)) {
  throw new Error(`Неверный диапазон тиков: ${lowerTick} / ${upperTick}.`);
}
const lowerActualPrice = Math.pow(1.0001, lowerTick);
const upperActualPrice = Math.pow(1.0001, upperTick);

const mintA = new PublicKey(poolInfo.mintA.address);
const mintB = new PublicKey(poolInfo.mintB.address);
const tokenProgramA = new PublicKey(poolInfo.mintA.programId);
const tokenProgramB = new PublicKey(poolInfo.mintB.programId);
const ataA = getAssociatedTokenAddressSync(mintA, signer.publicKey, false, tokenProgramA);
const ataB = getAssociatedTokenAddressSync(mintB, signer.publicKey, false, tokenProgramB);
const [accA, accB] = await Promise.all([
  getAccount(conn, ataA, 'confirmed', tokenProgramA),
  getAccount(conn, ataB, 'confirmed', tokenProgramB),
]);
const amountBaseRaw = 100n * (10n ** BigInt(poolInfo.mintA.decimals));
const amountOtherMaxRaw = 250n * (10n ** BigInt(poolInfo.mintB.decimals));
if (accA.amount < amountBaseRaw) throw new Error('Недостаточно MintA: для примера нужно 100 токенов.');
if (accB.amount < amountOtherMaxRaw) {
  // Maximum bound is intentionally conservative; actual consumed B may be smaller.
  throw new Error('Для учебного сценария нужно минимум 250 токенов MintB в кошельке.');
}
console.log('\n=== AYLA WEEK 11: предварительная проверка ===');
console.log('Devnet pool:', String(poolId));
console.log('Wallet:', String(signer.publicKey));
console.log('Pool mintA:', pool.mintA, '(в этом пуле это TVB)');
console.log('Pool mintB:', pool.mintB, '(в этом пуле это TVA)');
console.log('Price:', pool.price, 'Liquidity before:', pool.liquidity);
console.log('Tick lower:', lowerTick, 'Tick upper:', upperTick);
console.log('Actual tick-aligned price range:', lowerActualPrice.toFixed(6), '—', upperActualPrice.toFixed(6));
console.log('Base MintA planned:', '100');
console.log('Other MintB max:', '250', '(лимит, не обещание расхода)');
console.log('MintA wallet:', String(accA.amount));
console.log('MintB wallet:', String(accB.amount));
if (!args.send) {
  console.log('PREVIEW OK. Транзакции НЕ отправлены.');
  console.log('Чтобы открыть личную стартовую позицию, запусти: node scripts/ayla-week11-liquidity.mjs --send');
  process.exit(0);
}
if (BigInt(pool.liquidity) !== 0n) throw new Error('Ликвидность уже существует. Не открываем повторную стартовую позицию.');
console.log('Открываю учебную начальную позицию через Raydium из личного DEVNET-кошелька...');
const { execute, extInfo } = await raydium.clmm.openPositionFromBase({
  poolInfo,
  poolKeys,
  tickLower: lowerTick,
  tickUpper: upperTick,
  base: 'MintA',
  liquidity: new BN(0),
  baseAmount: new BN(amountBaseRaw.toString()),
  otherAmountMax: new BN(amountOtherMaxRaw.toString()),
  ownerInfo: { useSOLBalance: false },
  txVersion: TxVersion.V0,
  computeBudgetConfig: { units: 800000, microLamports: 1000 },
});
const { txId } = await execute({ sendAndConfirm: true });
console.log('SUCCESS TX:', explorer('tx', txId));
if (extInfo?.nftMint) console.log('POSITION NFT:', String(extInfo.nftMint));
const updated = await getClmmPool(conn, poolId);
console.log('Pool liquidity AFTER:', updated.liquidity);
console.log('POOL:', explorer('address', poolId));
