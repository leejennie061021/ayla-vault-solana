import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { parseArgs } from 'node:util';
import { Keypair } from '@solana/web3.js';
import { formatUnits } from '../src/amounts.js';
import {
  assertDevnet, connection, createUserCardIx, explorer, initVaultIxs, liveBalances, makeDemoMint, newNonce,
  paymentIxs, profileIx, publicKey, readProfile, sendInstructions, solTransfer, vaultIxs,
} from '../src/chain.js';

const { values: args } = parseArgs({
  options: {
    program: { type: 'string' }, wallet: { type: 'string' }, recipient: { type: 'string' },
    rpc: { type: 'string' }, alias: { type: 'string', default: 'Ayla Demo' },
  },
});
if (!args.program) throw new Error('Передайте --program PROGRAM_ID.');
const rpc = connection(args.rpc);
await assertDevnet(rpc);
const program = publicKey(args.program);
if (!(await rpc.getAccountInfo(program))?.executable) throw new Error('Программа отсутствует в Devnet.');
const wallet = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(await readFile(
  args.wallet ?? process.env.ANCHOR_WALLET ?? `${homedir()}/.config/solana/id.json`, 'utf8',
))));
const signer = {
  publicKey: wallet.publicKey,
  signTransaction(transaction) { transaction.partialSign(wallet); return transaction; },
};
const recipient = args.recipient ? publicKey(args.recipient) : Keypair.generate().publicKey;
if (recipient.equals(wallet.publicKey)) throw new Error('Укажите второй аккаунт получателя.');
const base = 1_000_000n;

async function send(label, instructions, signers = []) {
  const id = await sendInstructions(rpc, signer, instructions, signers);
  console.log(label, explorer('tx', id));
  return id;
}

console.log('Кошелёк', String(wallet.publicKey), 'Program ID', String(program));
await send('Перевод 0.001 тестового SOL', [solTransfer(wallet.publicKey, recipient, '0.001')]);
const profile = await readProfile(rpc, program, wallet.publicKey);
if (!profile.exists) await send('Профиль', [profileIx(program, wallet.publicKey, args.alias)]);
await send('Счётчик +1', [profileIx(program, wallet.publicKey)]);
const { mint, instructions, tokenProgram } = await makeDemoMint(rpc, wallet.publicKey);
console.log('Mint', String(mint.publicKey));
await send('Выпуск 20 tKZT', instructions, [mint]);
await send('Открытие Vault', initVaultIxs(program, wallet.publicKey, mint.publicKey, tokenProgram));
await send('Создание UserCard', [createUserCardIx(program, wallet.publicKey, mint.publicKey)]);
await send('Депозит 10', vaultIxs(program, wallet.publicKey, mint.publicKey, tokenProgram, 'deposit', 10n * base));
await send('Вывод 4', vaultIxs(program, wallet.publicKey, mint.publicKey, tokenProgram, 'withdraw', 4n * base));
const state = await liveBalances(rpc, wallet.publicKey, program, mint.publicKey);
console.log('После вывода', formatUnits(state.wallet), 'tKZT в кошельке и', formatUnits(state.shares), 'SHARE');
const pay = paymentIxs(program, wallet.publicKey, recipient, mint.publicKey, tokenProgram, base, 'INV-001', newNonce());
console.log('Receipt PDA', String(pay.receipt));
await send('Оплата INV-001', pay.instructions);
