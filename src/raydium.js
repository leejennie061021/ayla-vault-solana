import { CLMM, DEVNET_GENESIS } from './chain.js';
import { PublicKey } from '@solana/web3.js';
import Decimal from 'decimal.js';

export async function getClmmPool(conn, address) {
  if (await conn.getGenesisHash() !== DEVNET_GENESIS) throw new Error('Инспектор ожидает Solana Devnet.');
  const account = await conn.getAccountInfo(address);
  if (!account?.owner.equals(CLMM)) throw new Error('По этому адресу нет пула Raydium CLMM в Devnet.');
  const data = account.data;
  const poolDiscriminator = [247, 237, 227, 245, 215, 195, 222, 70];
  if (data.length < 273 || poolDiscriminator.some((value, i) => data[i] !== value)) {
    throw new Error('Этот аккаунт Raydium имеет другой тип.');
  }
  const u128 = (offset) => data.readBigUInt64LE(offset) + (data.readBigUInt64LE(offset + 8) << 64n);
  const price = new Decimal(u128(253).toString()).div(new Decimal(2).pow(64)).pow(2)
    .mul(new Decimal(10).pow(data[233] - data[234]));
  return {
    id: String(address), mintA: String(new PublicKey(data.subarray(73, 105))),
    mintB: String(new PublicKey(data.subarray(105, 137))), tickSpacing: data.readUInt16LE(235),
    liquidity: u128(237).toString(), price: price.toSignificantDigits(9).toString(),
    tick: data.readInt32LE(269),
  };
}
