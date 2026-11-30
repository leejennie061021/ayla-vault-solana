// WARNING: Legacy Playground demo; not compatible with UserCard update. Use scripts/devnet-demo.mjs in WSL instead.
// Ayla Vault | Solana Playground, Devnet
// Paste into client/client.ts after Build and Deploy.
// For the USDC flow use USE_DEVNET_USDC = true and fund this wallet with Devnet USDC.
import {
  Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction,
} from "@solana/web3.js";
import {
  ExtensionType, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createInitializeMetadataPointerInstruction, createInitializeMintInstruction,
  createMintToCheckedInstruction, getAssociatedTokenAddressSync, getMintLen,
} from "@solana/spl-token";
import { createInitializeInstruction, pack } from "@solana/spl-token-metadata";

const USE_DEVNET_USDC = false;
const RECIPIENT = ""; // Optional second Devnet wallet address.
const ALIAS = "Ayla Demo";
const PROGRAM = pg.PROGRAM_ID;
const WALLET = pg.wallet;
const OWNER = WALLET.publicKey;
const RPC = pg.connection;
const DEVNET = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const MEMO = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const USDC = new PublicKey("4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU");
const explorer = (kind: string, value: string) =>
  `https://explorer.solana.com/${kind}/${value}?cluster=devnet`;

const discriminators = {
  create_profile: [225, 205, 234, 143, 17, 186, 50, 220],
  increment_counter: [16, 125, 2, 171, 73, 24, 207, 229],
  initialize_vault: [48, 191, 163, 44, 71, 129, 63, 164],
  deposit: [242, 35, 198, 137, 82, 225, 242, 182],
  withdraw: [183, 18, 70, 156, 148, 109, 161, 34],
  pay: [119, 18, 216, 65, 192, 117, 122, 220],
  initialize_reserve: [91, 188, 92, 135, 153, 155, 112, 16],
  initialize_share_mint: [54, 64, 217, 186, 102, 87, 48, 34],
  register_member: [44, 19, 160, 59, 17, 122, 38, 16],
};

const meta = (pubkey: PublicKey, isWritable = false, isSigner = false) => ({
  pubkey, isWritable, isSigner,
});
const system = meta(SystemProgram.programId);
function u64(n: number) {
  // Demo amounts and nonce fit in the JavaScript safe-integer range.
  const data = Buffer.alloc(8);
  data.writeUInt32LE(n % 2 ** 32, 0);
  data.writeUInt32LE(Math.floor(n / 2 ** 32), 4);
  return data;
}
function stringBytes(value: string) {
  const data = Buffer.from(value, "utf8");
  const len = Buffer.alloc(4);
  len.writeUInt32LE(data.length, 0);
  return Buffer.concat([len, data]);
}
function pda(label: string, ...extra: Uint8Array[]) {
  return PublicKey.findProgramAddressSync([Buffer.from(label), ...extra], PROGRAM)[0];
}
function ix(name: keyof typeof discriminators, keys: ReturnType<typeof meta>[], ...data: Buffer[]) {
  return new TransactionInstruction({
    programId: PROGRAM, keys,
    data: Buffer.concat([Buffer.from(discriminators[name]), ...data]),
  });
}
function openTokenAccount(mint: PublicKey, authority: PublicKey, tokenProgram: PublicKey) {
  const address = getAssociatedTokenAddressSync(mint, authority, false, tokenProgram);
  return {
    address,
    create: createAssociatedTokenAccountIdempotentInstruction(OWNER, address, authority, mint, tokenProgram),
  };
}

async function send(label: string, instructions: TransactionInstruction[], signers: Keypair[] = []) {
  const latest = await RPC.getLatestBlockhash("confirmed");
  const tx = new Transaction({ feePayer: OWNER, ...latest }).add(...instructions);
  if (signers.length) tx.partialSign(...signers);
  const signed = await WALLET.signTransaction(tx);
  const signature = await RPC.sendRawTransaction(signed.serialize(), { preflightCommitment: "confirmed" });
  console.log(label, explorer("tx", signature));
  for (let i = 0; i < 25; i++) {
    const status = (await RPC.getSignatureStatuses([signature])).value[0];
    if (status?.err) throw new Error(JSON.stringify(status.err));
    if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized") return;
    await new Promise(resolve => setTimeout(resolve, 1400));
  }
  throw new Error("Проверьте напечатанную подпись в Explorer перед повторным запуском.");
}

async function createAylaToken() {
  const mint = Keypair.generate();
  const mintKey = mint.publicKey;
  const token = TOKEN_2022_PROGRAM_ID;
  const ownerToken = openTokenAccount(mintKey, OWNER, token);
  const info = {
    mint: mintKey, updateAuthority: OWNER, name: "Ayla Test Tenge", symbol: "tKZT",
    uri: "", additionalMetadata: [] as [string, string][],
  };
  const mintLen = getMintLen([ExtensionType.MetadataPointer]);
  const lamports = await RPC.getMinimumBalanceForRentExemption(mintLen + 4 + pack(info).length);
  console.log("Mint tKZT", mintKey.toBase58());
  await send("Выпуск 20 tKZT", [
    SystemProgram.createAccount({
      fromPubkey: OWNER, newAccountPubkey: mintKey, lamports, space: mintLen, programId: token,
    }),
    createInitializeMetadataPointerInstruction(mintKey, null, mintKey, token),
    createInitializeMintInstruction(mintKey, 6, OWNER, null, token),
    createInitializeInstruction({
      programId: token, metadata: mintKey, updateAuthority: OWNER, mint: mintKey,
      mintAuthority: OWNER, name: info.name, symbol: info.symbol, uri: info.uri,
    }),
    ownerToken.create,
    createMintToCheckedInstruction(mintKey, ownerToken.address, OWNER, 20000000, 6, [], token),
  ], [mint]);
  return mintKey;
}

async function main() {
  if (await RPC.getGenesisHash() !== DEVNET) throw new Error("Выберите Devnet в Playground.");
  if (!PROGRAM || !(await RPC.getAccountInfo(PROGRAM))?.executable) throw new Error("Сначала нажмите Build и Deploy.");
  const recipient = RECIPIENT ? new PublicKey(RECIPIENT) : Keypair.generate().publicKey;
  if (recipient.equals(OWNER)) throw new Error("Укажите второй аккаунт получателя.");
  console.log("Кошелёк", OWNER.toBase58());
  console.log("Program ID", PROGRAM.toBase58());
  console.log("Получатель", recipient.toBase58());

  await send("Первая транзакция, 0.001 SOL", [
    SystemProgram.transfer({ fromPubkey: OWNER, toPubkey: recipient, lamports: 1000000 }),
  ]);

  const profile = pda("profile", OWNER.toBuffer());
  if (!await RPC.getAccountInfo(profile)) {
    await send("Профиль PDA", [ix("create_profile", [meta(profile, true), meta(OWNER, true, true), system], stringBytes(ALIAS))]);
  }
  await send("Anchor Counter +1", [ix("increment_counter", [meta(profile, true), meta(OWNER, false, true)])]);

  const mint = await createAylaToken();
  const token = TOKEN_2022_PROGRAM_ID;
  const vault = pda("vault", mint.toBuffer());
  const reserve = pda("vault_tokens", mint.toBuffer());
  const shares = pda("share_mint", mint.toBuffer());
  const myToken = openTokenAccount(mint, OWNER, token);
  const myShares = openTokenAccount(shares, OWNER, TOKEN_PROGRAM_ID);
  const member = pda("member", vault.toBuffer(), OWNER.toBuffer());
  const payer = meta(OWNER, true, true);
  await send("Открытие Vault", [
    ix("initialize_vault", [meta(vault, true), meta(mint), payer, meta(token), system]),
    ix("initialize_reserve", [meta(vault), meta(reserve, true), meta(mint), payer, meta(token), system]),
    ix("initialize_share_mint", [meta(vault), meta(shares, true), meta(mint), payer, meta(TOKEN_PROGRAM_ID), system]),
  ]);
  const operate = (name: "deposit" | "withdraw", amount: number) => ix(name, [
    meta(vault, true), meta(reserve, true), meta(shares, true), meta(myToken.address, true),
    meta(myShares.address, true), meta(mint), meta(OWNER, false, true), meta(token), meta(TOKEN_PROGRAM_ID),
    meta(member, true),
  ], u64(amount));
  await send("Депозит 10 tKZT", [
    myShares.create,
    ix("register_member", [meta(member, true), meta(vault), meta(OWNER, true, true), system]),
    operate("deposit", 10000000),
  ]);
  console.log("Vault Member PDA", member.toBase58());
  await send("Вывод 4 SHARE", [operate("withdraw", 4000000)]);
  const walletToken = (await RPC.getTokenAccountBalance(myToken.address)).value.uiAmountString;
  const ownedShares = (await RPC.getTokenAccountBalance(myShares.address)).value.uiAmountString;
  console.log("После вывода, tKZT в кошельке", walletToken, "SHARE", ownedShares);

  const payMint = USE_DEVNET_USDC ? USDC : mint;
  const payProgram = USE_DEVNET_USDC ? TOKEN_PROGRAM_ID : token;
  const a = openTokenAccount(payMint, OWNER, payProgram);
  const b = openTokenAccount(payMint, recipient, payProgram);
  const nonce = u64(Date.now());
  const receipt = pda("payment", OWNER.toBuffer(), nonce);
  console.log("Receipt PDA", receipt.toBase58());
  await send(USE_DEVNET_USDC ? "Платёж 1 USDC" : "Платёж 1 tKZT", [
    a.create, b.create, ix("pay", [
      meta(receipt, true), meta(OWNER, true, true), meta(recipient), meta(payMint),
      meta(a.address, true), meta(b.address, true), meta(payProgram), meta(MEMO), system,
    ], nonce, u64(1000000), stringBytes("INV-001")),
  ]);
  console.log(JSON.stringify({
    programId: PROGRAM.toBase58(), demoMint: mint.toBase58(), address: OWNER.toBase58(),
    receipt: receipt.toBase58(),
  }));
}
await main();
