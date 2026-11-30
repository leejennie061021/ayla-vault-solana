import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { parseArgs } from 'node:util';
import { Keypair, PublicKey } from '@solana/web3.js';
import { ClmmConfigLayout, DEVNET_PROGRAM_ID, Raydium, TxVersion, getPdaPoolId } from '@raydium-io/raydium-sdk-v2';
import Decimal from 'decimal.js';
import { assertDevnet, connection, explorer, getAsset, makeDemoMint, sendInstructions } from '../src/chain.js';
import { getClmmPool } from '../src/raydium.js';

const { values: args } = parseArgs({
  options: {
    'mint-a': { type: 'string' }, 'mint-b': { type: 'string' },
    'inspect': { type: 'string' }, 'price': { type: 'string', default: '1' },
    'wallet': { type: 'string' }, 'rpc': { type: 'string' }, 'send': { type: 'boolean' }, 'check-config': { type: 'boolean' },
  },
});
const conn = connection(args.rpc);
const programId = DEVNET_PROGRAM_ID.CLMM_PROGRAM_ID;

if (args.inspect) {
  console.log(await getClmmPool(conn, new PublicKey(args.inspect)));
} else {
  await assertDevnet(conn);
  const initialPrice = new Decimal(args.price);
  if (!initialPrice.isFinite() || initialPrice.lte(0)) throw new Error('Цена должна быть положительной.');
  if (args['check-config'] && args.send) throw new Error('Запускайте либо --check-config, либо --send, не вместе.');
  if (!args['check-config'] && !args.send && (!args['mint-a'] || !args['mint-b'])) {
    console.log('Для выпуска пары и создания пула используйте --send. Для расчёта адреса укажите --mint-a и --mint-b.');
    process.exit(0);
  }

  const owner = args.send ? Keypair.fromSecretKey(Uint8Array.from(JSON.parse(await readFile(
    args.wallet ?? process.env.ANCHOR_WALLET ?? `${homedir()}/.config/solana/id.json`, 'utf8',
  )))) : undefined;
  // On Devnet the CLMM config indices may differ from Mainnet.
  // Discover real on-chain AmmConfig PDAs and select by fee/tick parameters,
  // never assume a fixed index. Read-only discovery costs no SOL.
  const foundConfigs = [];
  const configCandidates = Array.from({ length: 128 }, (_, index) => {
    const indexBytes = Buffer.alloc(2);
    indexBytes.writeUInt16LE(index, 0);
    const [address] = PublicKey.findProgramAddressSync(
      [Buffer.from('amm_config'), indexBytes], programId,
    );
    return { index, address };
  });
  for (let offset = 0; offset < configCandidates.length; offset += 40) {
    const batch = configCandidates.slice(offset, offset + 40);
    const accounts = await conn.getMultipleAccountsInfo(
      batch.map(({ address }) => address), 'confirmed',
    );
    for (let j = 0; j < accounts.length; j++) {
      const account = accounts[j];
      if (!account || !account.owner.equals(programId)) continue;
      const parsed = ClmmConfigLayout.decode(account.data);
      const decodedIndex = Number(parsed.index);
      if (decodedIndex !== batch[j].index) {
        throw new Error(`Ошибка индекса конфигурации ${batch[j].index}: on-chain=${decodedIndex}`);
      }
      foundConfigs.push({
        id: batch[j].address, index: decodedIndex,
        protocolFeeRate: Number(parsed.protocolFeeRate),
        tradeFeeRate: Number(parsed.tradeFeeRate),
        tickSpacing: Number(parsed.tickSpacing),
        fundFeeRate: account.data.readUInt32LE(53),
        fundOwner: '', description: '',
      });
    }
  }
  console.log('Доступные конфигурации Raydium CLMM Devnet (чтение без списания SOL):');
  for (const candidate of foundConfigs) {
    console.log(`  index=${candidate.index}; fee=${candidate.tradeFeeRate / 10000}%; tickSpacing=${candidate.tickSpacing}; id=${candidate.id}`);
  }
  const config = foundConfigs.find(({ tradeFeeRate, tickSpacing }) =>
    tradeFeeRate === 2500 && tickSpacing === 60,
  );
  if (!config) {
    throw new Error('В Devnet не найдена конфигурация CLMM 0.25% / tick spacing 60 среди индексов 0..127. Пул и новые токены НЕ создавались. Пришлите строки с index, fee и tickSpacing — выберем следующий шаг.');
  }
  const configId = config.id;
  console.log(`Выбрана конфигурация 0.25%/60: index=${config.index}, id=${configId}`);
  if (args['check-config']) {
    console.log('OK: конфигурация найдена. Проверка завершена БЕЗ отправки транзакций и списания SOL.');
    process.exit(0);
  }
  const raydium = await Raydium.load({
    owner, connection: conn, cluster: 'devnet', disableFeatureCheck: true, disableLoadToken: true,
    blockhashCommitment: 'confirmed',
  });
  const signer = owner && {
    publicKey: owner.publicKey,
    signTransaction(transaction) { transaction.partialSign(owner); return transaction; },
  };

  async function assetFor(id, symbol) {
    if (id) return getAsset(conn, new PublicKey(id));
    const { mint, instructions } = await makeDemoMint(conn, owner.publicKey, { legacy: true, name: symbol, symbol, amount: 1000000n });
    const tx = await sendInstructions(conn, signer, instructions, [mint]);
    console.log(`${symbol} ${mint.publicKey} ${explorer('tx', tx)}`);
    return { ...await getAsset(conn, mint.publicKey), symbol, name: symbol };
  }

  const a = await assetFor(args['mint-a'], 'TVA');
  const b = await assetFor(args['mint-b'], 'TVB');
  if (a.mint.equals(b.mint)) throw new Error('Для пула нужны разные mint.');
  const ordered = Buffer.compare(a.mint.toBuffer(), b.mint.toBuffer()) < 0 ? [a, b] : [b, a];
  const { publicKey: pool } = getPdaPoolId(programId, new PublicKey(config.id), ordered[0].mint, ordered[1].mint);
  if (await conn.getAccountInfo(pool)) {
    console.log('Пул уже существует', String(pool), explorer('address', pool));
    process.exit(0);
  }
  console.log('CLMM PDA', String(pool), 'fee 0.25% / tick spacing 60');
  if (args.send) {
    const tokenInfo = token => ({
      chainId: 103, address: String(token.mint), programId: String(token.owner), logoURI: '',
      decimals: token.decimals, symbol: token.symbol, name: token.name, tags: [], extensions: {},
    });
    const { execute } = await raydium.clmm.createPool({
      programId, mint1: tokenInfo(a), mint2: tokenInfo(b),
      ammConfig: config,
      initialPrice, txVersion: TxVersion.LEGACY,
    });
    const { txId } = await execute({ sendAndConfirm: true });
    const confirmed = await getClmmPool(conn, pool);
    console.log('Транзакция', explorer('tx', txId));
    console.log('Пул', explorer('address', pool), confirmed);
  }
}
