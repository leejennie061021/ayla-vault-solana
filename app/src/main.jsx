import './polyfills.js';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Activity, ArrowDownLeft, ArrowRight, ArrowUpRight, ChevronDown, CircleHelp, Coins, ExternalLink,
  Fingerprint, Layers3, LayoutGrid, LockKeyhole, Menu, Moon, Radio, RefreshCw, Search, Send, Settings2, Sun, Wallet, X,
  Sparkles, ShieldCheck,
} from 'lucide-react';
import {
  CIRCLE_DEVNET_USDC, CLMM, connection, explorer, getAsset, initVaultIxs, liveBalances, makeDemoMint, newNonce,
  paymentIxs, profileIx, createUserCardIx, publicKey, readProfile, readMemberCard, readReceipt, sendInstructions, short, solTransfer,
  summarizeTransaction, vaultAddresses, vaultIxs, DEVNET_RPC, DEVNET_GENESIS,
} from './chain.js';
import { bytes, formatUnits, units } from './amounts.js';
import './style.css';
import './solana-theme.css';
import { initialClmm, demoCreatePool, demoSwap, demoOpenPosition, demoAccrueFees, demoCollectFees, demoClosePosition } from './clmm-demo.js';

const sections = [
  ['home', 'Обзор', LayoutGrid],
  ['pay', 'Платежи', Send],
  ['profile', 'Профиль', Fingerprint],
  ['inspect', 'Транзакции', Activity],
  ['pool', 'Raydium CLMM', Layers3],
  ['strategy', 'Swap & Positions', Coins],
];
const baseDemo = {
  wallet: 20_000_000n, reserve: 0n, shares: 0n, sol: 2_000_000_000,
  profile: null, history: [], receipt: null, clmm: initialClmm(),
};
const now = () => Date.now() / 1000;
const samplePool = 'AivggrWKWfWiatkts38JJyMxDZ8C7t7mHqGdbSUpmyY5';
const fresh = { programId: '2BwR6nNXmBkfuzEc87uuoh62Rv1dNi58Nw4inVjbX4Wc', demoMint: '8KNgYgDPj7daWYgys7uz8neextzKamNV6ydPsh2NSWfm', address: '', raydiumPool: samplePool, rpc: DEVNET_RPC };
const settingsKey = 'ayla.settings.v14.live';
const themeKey = 'ayla.visual.theme.v2';

function initialTheme() {
  try { return window.localStorage.getItem(themeKey) === 'light' ? 'light' : 'dark'; }
  catch { return 'dark'; }
}


function receiptLink(program, address) {
  const link = new URL(location.href);
  link.search = new URLSearchParams({ program: String(program), receipt: address }).toString();
  link.hash = '';
  return link.href;
}

function localSettings() {
  try { return JSON.parse(localStorage.getItem(settingsKey)) ?? {}; }
  catch { return {}; }
}

function AccountLink({ id, type = 'address', compact = false }) {
  if (!id) return '—';
  return <a className="mono account-link" href={explorer(type, id)} target="_blank" rel="noreferrer" title={id}>
    {compact ? short(id, 7) : id}<ExternalLink size={13} />
  </a>;
}

function Logo() {
  return <span className="logo"><span className="logo-mark"><i /><i /><i /></span><span>Ayla<span className="brand-end"> Vault</span></span></span>;
}

function SectionHeader({ title, detail }) {
  return <div className="section-header"><h1>{title}</h1><p>{detail}</p></div>;
}

function CardHead({ icon: Icon, title, children }) {
  return <div className="card-head"><span className="card-icon"><Icon size={18} /></span><h2>{title}</h2>{children}</div>;
}

function Metric({ label, icon: Icon, value, currency, caption }) {
  return <div className="metric">
    <div><span>{label}</span><Icon size={17} /></div>
    <strong>{value} <small>{currency}</small></strong>
    <p>{caption}</p>
  </div>;
}

function BalanceRows({ data, symbol, scale, live }) {
  const items = [
    ['Токены в кошельке', data?.wallet],
    ['Токены в резерве', data?.reserve],
    ['Выпущено долей', live ? data?.supply : data?.shares],
  ];
  return <div className="balance-rows">{items.map(([label, amount], index) => <div key={label}>
    <span><i className={`color-${index}`}/>{label}</span>
    <b>{formatUnits(amount, scale)} <small>{index === 2 ? 'SHARE' : symbol}</small></b>
  </div>)}</div>;
}

function History({ rows, live, onSelect, compact = false }) {
  return <div className="history-wrap"><table>
    <thead><tr><th>Операция</th><th>Время</th><th>Сумма / слот</th><th>Статус</th>{live && <th>Explorer</th>}</tr></thead>
    <tbody>{rows.length === 0 ? <tr><td colSpan={live ? 5 : 4} className="empty">Здесь появятся операции.</td></tr> :
      rows.slice(0, compact ? 5 : 10).map((row, index) => <tr key={row.signature || index}>
        <td><button className="table-button" type="button" disabled={!row.signature} onClick={() => onSelect(row.signature)}>
          <span className="tx-icon">{row.label === 'Депозит' ? <ArrowDownLeft size={16} /> : <ArrowUpRight size={16} />}</span>
          {row.label || short(row.signature, 6)}
        </button></td>
        <td>{row.blockTime ? new Date(row.blockTime * 1000).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' }) : '—'}</td>
        <td className="mono">{row.amount ?? row.slot ?? '—'}</td>
        <td><span className={row.err ? 'pill failed' : 'pill success'}>{row.err ? 'Ошибка' : live ? 'Подтверждено' : 'Симуляция'}</span></td>
        {live && <td><AccountLink id={row.signature} type="tx" compact /></td>}
      </tr>)}</tbody>
  </table></div>;
}

function App() {
  const [route, setRoute] = useState('home');
  const [theme, setTheme] = useState(initialTheme);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#0A0915' : '#F6F5FF');
    try { window.localStorage.setItem(themeKey, theme); } catch { /* Storage might not be available for local files. */ }
  }, [theme]);
  const [live, setLive] = useState(true);
  const [drawer, setDrawer] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settings, setSettings] = useState(() => ({ ...fresh, ...localSettings() }));
  const [draft, setDraft] = useState(settings);
  const [wallet, setWallet] = useState(null);
  const [walletKey, setWalletKey] = useState('');
  const [demo, setDemo] = useState(baseDemo);
  const [data, setData] = useState(null);
  const [profile, setProfile] = useState(null);
  const [member, setMember] = useState(null);
  const [history, setHistory] = useState([]);
  const [programHistory, setProgramHistory] = useState([]);
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState('');
  const [action, setAction] = useState('deposit');
  const [amount, setAmount] = useState('1');
  const [alias, setAlias] = useState('');
  const [recipient, setRecipient] = useState('');
  const [reference, setReference] = useState('INV-001');
  const [paymentAmount, setPaymentAmount] = useState('1');
  const [currency, setCurrency] = useState('token');
  const [receiptInput, setReceiptInput] = useState('');
  const [receipt, setReceipt] = useState(null);
  const [signature, setSignature] = useState('');
  const [inspection, setInspection] = useState(null);
  const [historyTab, setHistoryTab] = useState('wallet');
  const [poolInput, setPoolInput] = useState(settings.raydiumPool);
  const [pool, setPool] = useState(null);
  const [swapAmount, setSwapAmount] = useState('2');
  const [swapDirection, setSwapDirection] = useState('AtoB');
  const [positionAmountA, setPositionAmountA] = useState('2');
  const [positionAmountB, setPositionAmountB] = useState('1');
  const [lowerPrice, setLowerPrice] = useState('0.8');
  const [upperPrice, setUpperPrice] = useState('1.2');

  const owner = walletKey || settings.address;
  const conn = useMemo(() => connection(settings.rpc), [settings.rpc]);
  const current = live ? data : demo;
  const scale = live ? data?.asset?.decimals ?? 6 : 6;
  const symbol = live ? data?.asset?.symbol ?? 'TVA' : 'tKZT';
  const displayedProfile = live ? profile : demo.profile;
  const displayedReceipt = live ? receipt : demo.receipt;
  const isTokenPayment = currency !== 'SOL';
  const paymentSymbol = currency === 'USDC' ? 'USDC' : symbol;
  const displayedHistory = live ? (historyTab === 'program' ? programHistory : history) : demo.history;

  useEffect(() => {
    if (location.protocol === 'file:') return;
    fetch('./config.json').then(res => res.json()).then(config => {
      setSettings(previous => ({
        ...previous,
        programId: previous.programId || config.programId || '',
        demoMint: previous.demoMint || config.demoMint || '',
        raydiumPool: previous.raydiumPool || config.raydiumPool || '',
      }));
      setPoolInput(previous => previous || config.raydiumPool || '');
    }).catch(() => {});
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const address = params.get('receipt');
    const programId = params.get('program');
    if (!address || !programId) return;
    let active = true;
    (async () => {
      const program = publicKey(programId, 'Program ID');
      const receiptKey = publicKey(address, 'Receipt PDA');
      setRoute('pay');
      setLive(true);
      setReceiptInput(address);
      const rpc = connection();
      const row = await readReceipt(rpc, program, receiptKey);
      const asset = await getAsset(rpc, publicKey(row.mint));
      if (active) setReceipt({ ...row, address, decimals: asset.decimals, symbol: asset.symbol, link: receiptLink(program, address) });
    })().catch(error => {
      if (active) setStatus({ error: true, message: error.message });
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!wallet?.on) return undefined;
    const changed = key => {
      setWalletKey(key?.toBase58() ?? '');
      setData(null);
      setReceipt(null);
      setHistory([]);
      setProfile(null);
      if (!key) setWallet(null);
    };
    const disconnected = () => changed(null);
    wallet.on('accountChanged', changed);
    wallet.on('disconnect', disconnected);
    return () => {
      wallet.off?.('accountChanged', changed);
      wallet.off?.('disconnect', disconnected);
    };
  }, [wallet]);

  const refresh = useCallback(async (active = () => true) => {
    const key = owner ? publicKey(owner) : null;
    const program = settings.programId ? publicKey(settings.programId, 'Program ID') : null;
    const mint = settings.demoMint ? publicKey(settings.demoMint, 'Mint') : null;
    const genesis = await conn.getGenesisHash();
    if (genesis !== DEVNET_GENESIS) throw new Error('RPC не подключён к Solana Devnet.');
    const tasks = [
      liveBalances(conn, key, program, mint),
      key ? conn.getSignaturesForAddress(key, { limit: 10 }) : [],
      program ? conn.getSignaturesForAddress(program, { limit: 10 }) : [],
      key && program ? readProfile(conn, program, key) : null,
      key && program && mint ? readMemberCard(conn, program, key, mint) : null,
    ];
    const [balances, walletRows, programRows, profileInfo, memberInfo] = await Promise.allSettled(tasks);
    const val = entry => entry.status === 'fulfilled' ? entry.value : null;
    if (!active()) return;
    setData(val(balances));
    setHistory(val(walletRows) ?? []);
    setProgramHistory(val(programRows) ?? []);
    setProfile(val(profileInfo));
    setMember(val(memberInfo));
    if (balances.status === 'rejected') throw balances.reason;
    const failed = [walletRows, programRows, profileInfo, memberInfo].find(result => result.status === 'rejected');
    if (failed) throw new Error('Часть данных RPC недоступна. Нажмите «Обновить».');
  }, [conn, owner, settings.programId, settings.demoMint]);

  useEffect(() => {
    if (!live) return undefined;
    let active = true;
    setData(null);
    setProfile(null);
    setMember(null);
    setHistory([]);
    setProgramHistory([]);
    refresh(() => active).catch(error => {
      if (active) setStatus({ error: true, message: error.message });
    });
    return () => { active = false; };
  }, [live, refresh]);

  useEffect(() => {
    if (!settingsOpen) return undefined;
    const close = event => { if (event.key === 'Escape') setSettingsOpen(false); };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [settingsOpen]);

  function switchMode(next) {
    setStatus(null);
    setLive(next);
    setInspection(null);
    setReceipt(null);
    if (!next) {
      setHistoryTab('wallet');
      if (currency === 'USDC') setCurrency('token');
    }
  }

  function move(next) { setRoute(next); setDrawer(false); }
  function openSettings() { setDraft(settings); setSettingsOpen(true); }
  function updateSettings(next) {
    try { localStorage.setItem(settingsKey, JSON.stringify(next)); } catch { /* Browser can disallow storage. */ }
    setSettings(next);
  }

  function saveSettings(event) {
    event.preventDefault();
    try {
      const next = Object.fromEntries(Object.entries(draft).map(([key, value]) => [key, value.trim()]));
      for (const field of ['programId', 'demoMint', 'address', 'raydiumPool']) if (next[field]) publicKey(next[field], field);
      if (!next.rpc) next.rpc = DEVNET_RPC;
      if (new URL(next.rpc).protocol !== 'https:') throw new Error('RPC должен использовать HTTPS.');
      updateSettings(next);
      setPoolInput(next.raydiumPool);
      setInspection(null);
      setPool(null);
      setReceipt(null);
      setSettingsOpen(false);
      setStatus(null);
      setLive(true);
    } catch (error) { setStatus({ error: true, message: error.message }); }
  }

  async function perform(label, fn, afterRefresh = false) {
    setBusy(label);
    setStatus(null);
    try {
      await fn();
      if (afterRefresh && live) {
        try { await refresh(); }
        catch (error) {
          setStatus(previous => ({ ...previous, message: `${previous?.message ?? 'Операция подтверждена.'} Балансы пока недоступны. ${error.message}` }));
        }
      }
    } catch (error) {
      const logs = error.transactionLogs;
      const anchor = logs?.find(line => line.includes('AnchorError'))?.split('Error Message: ')[1];
      setStatus({ error: true, message: anchor || error.message || 'Операция не выполнена.', signature: error.signature });
    } finally { setBusy(''); }
  }

  function signer() {
    if (!wallet?.publicKey || !walletKey || String(wallet.publicKey) !== walletKey) throw new Error('Подключите Phantom или Solflare для подписи. Просмотр Devnet не даёт права подписывать транзакции.');
    return wallet;
  }

  async function programKey() {
    if (!settings.programId) throw new Error('Укажите Program ID Ayla в настройках.');
    const key = publicKey(settings.programId);
    const account = await conn.getAccountInfo(key);
    if (!account?.executable) throw new Error('Программа по указанному адресу ещё не развёрнута в Devnet.');
    return key;
  }

  function assetKey() {
    if (!settings.demoMint) throw new Error('В настройках отсутствует адрес основного Mint (TVA).');
    return publicKey(settings.demoMint);
  }

  function done(message, tx) { setStatus({ message, signature: tx }); }

  async function connectWallet() {
    if (wallet) { await wallet.disconnect?.(); setWallet(null); setWalletKey(''); return; }
    const provider = window.phantom?.solana ?? window.solflare ?? window.solana;
    if (!provider?.connect || !provider?.signTransaction) throw new Error('Откройте сайт с Phantom или Solflare. Адрес Playground можно добавить в настройках для просмотра.');
    const connected = await provider.connect();
    setWallet(provider);
    setWalletKey(String(connected?.publicKey ?? provider.publicKey));
    setLive(true);
    done('Кошелёк подключён.');
  }

  function entitlement(label, n) {
    return { label, amount: n, blockTime: now() };
  }

  function operate(event) {
    event.preventDefault();
    perform(action === 'deposit' ? 'Внесение' : 'Вывод', async () => {
      const n = units(amount, scale);
      const isDeposit = action === 'deposit';
      if (!live) {
        if (!isDeposit && (demo.clmm.position || demo.reserve < demo.shares)) throw new Error('Стратегия CLMM ещё не закрыта или резерв токена A меньше выпущенных SHARE.');
        if (n > (isDeposit ? demo.wallet : demo.shares)) throw new Error(isDeposit ? 'Недостаточно тестовых токенов.' : 'Недостаточно долей.');
        const delta = isDeposit ? n : -n;
        setDemo(prev => ({
          ...prev, wallet: prev.wallet - delta, reserve: prev.reserve + delta, shares: prev.shares + delta,
          history: [entitlement(isDeposit ? 'Депозит' : 'Вывод', formatUnits(n, scale)), ...prev.history],
        }));
        done(isDeposit ? 'Симуляция депозита выполнена.' : 'Симуляция вывода выполнена.');
        return;
      }
      const signerWallet = signer();
      if (!member?.exists) throw new Error('Сначала создай UserCard на странице «Профиль».');
      if (data?.inMarket || data?.guardActive) throw new Error('Vault занят в Raydium: депозит и вывод временно заблокированы.');
      const program = await programKey();
      const mint = assetKey();
      const asset = await getAsset(conn, mint);
      const quantity = units(amount, asset.decimals);
      const available = isDeposit ? data?.wallet : data?.shares;
      if (available == null || quantity > available) throw new Error(isDeposit ? 'Недостаточно TVA в подключённом кошельке.' : 'Недостаточно SHARE в подключённом кошельке.');
      const total = data?.recordedTokens ?? 0n;
      const outstanding = data?.recordedShares ?? 0n;
      const quote = isDeposit
        ? (outstanding === 0n ? quantity : total > 0n ? quantity * outstanding / total : 0n)
        : (outstanding > 0n ? quantity * total / outstanding : 0n);
      if (quote === 0n) throw new Error('Сумма слишком мала для пропорционального расчёта SHARE / TVA.');
      // Refresh the market state immediately before opening Phantom; the Rust
      // contract independently enforces all limits on-chain.
      const latest = await liveBalances(conn, signerWallet.publicKey, program, mint);
      if (latest.inMarket || latest.guardActive) throw new Error('Vault перешёл в рыночный режим. Обновите данные.');
      const tx = await sendInstructions(conn, signerWallet, vaultIxs(program, signerWallet.publicKey, mint, asset.owner, action, quantity));
      done(isDeposit ? 'Депозит подтверждён.' : 'Вывод подтверждён.', tx);
    }, true);
  }

  function performClmm(event, step) {
    event?.preventDefault();
    perform('Raydium CLMM · ' + step, async () => {
      if (live) {
        throw new Error('Браузерная отправка административных CLMM-инструкций отключена для безопасности. Реальные CPI проверены в Devnet; здесь отображается их состояние в режиме чтения.');
      }
      let updated;
      if (step === 'pool') updated = demoCreatePool(demo);
      else if (step === 'swap') updated = demoSwap(demo, units(swapAmount), swapDirection);
      else if (step === 'open') updated = demoOpenPosition(demo, units(positionAmountA), units(positionAmountB), Number(lowerPrice), Number(upperPrice));
      else if (step === 'trades') updated = demoAccrueFees(demo);
      else if (step === 'collect') updated = demoCollectFees(demo);
      else if (step === 'close') updated = demoClosePosition(demo);
      else throw new Error('Неизвестная операция стратегии.');
      setDemo(updated);
      done({ pool:'Демонстрационный пул создан.', swap:'Swap выполнен только в симуляции.',
        open:'Позиция открыта в симуляции.', trades:'Демо-сделки начислили учебные комиссии.',
        collect:'Учебные комиссии перечислены в резерв.', close:'Позиция закрыта в симуляции.' }[step]);
    });
  }

  function mintDemo() {
    perform('Выпуск токенов', async () => {
      const w = signer();
      if (settings.demoMint) throw new Error('Для выпуска нового mint очистите поле Mint в настройках.');
      const { mint, instructions } = await makeDemoMint(conn, w.publicKey);
      const address = String(mint.publicKey);
      try {
        const tx = await sendInstructions(conn, w, instructions, [mint]);
        updateSettings({ ...settings, demoMint: address });
        done('Выпущено 20 tKZT.', tx);
      } catch (error) {
        if (error.signature) {
          updateSettings({ ...settings, demoMint: address });
          error.message += ` Mint: ${address}`;
        }
        throw error;
      }
    });
  }

  function openVault() {
    perform('Открытие Vault', async () => {
      const w = signer();
      const program = await programKey();
      const mint = assetKey();
      const asset = await getAsset(conn, mint);
      const { state } = vaultAddresses(program, mint);
      if (await conn.getAccountInfo(state)) throw new Error('Хранилище уже создано.');
      const tx = await sendInstructions(conn, w, initVaultIxs(program, w.publicKey, mint, asset.owner));
      done('Хранилище открыто.', tx);
    }, true);
  }

  function createCard() {
    perform('Создание UserCard', async () => {
      const w = signer();
      if (!live) {
        done('В деморежиме карточка уже создана для тестового кошелька.');
        return;
      }
      if (member?.exists) throw new Error('Карточка уже создана.');
      const tx = await sendInstructions(conn, w, [createUserCardIx(await programKey(), w.publicKey, assetKey())]);
      done('UserCard PDA создана.', tx);
    }, true);
  }

  function changeProfile(event, increment = false) {
    event?.preventDefault();
    perform(increment ? 'Обновление счётчика' : 'Создание профиля', async () => {
      const name = increment ? null : bytes(alias, 32, 'Имя');
      if (!live) {
        if (increment && !demo.profile) throw new Error('Сначала создайте профиль.');
        if (!increment && demo.profile) throw new Error('Профиль уже создан.');
        setDemo(previous => ({
          ...previous, profile: increment ? { ...previous.profile, counter: previous.profile.counter + 1n } : { alias: name, counter: 0n, exists: true },
          history: [entitlement(increment ? 'Счётчик +1' : 'Профиль создан', '—'), ...previous.history],
        }));
        done('Профиль обновлён в симуляции.');
        return;
      }
      const w = signer();
      const tx = await sendInstructions(conn, w, [profileIx(await programKey(), w.publicKey, name)]);
      done(increment ? 'Счётчик увеличен.' : 'Профиль создан.', tx);
    }, true);
  }

  function pay(event) {
    event.preventDefault();
    perform('Отправка платежа', async () => {
      const ref = isTokenPayment ? bytes(reference, 40, 'Номер счёта') : '';
      if (!live) {
        const sol = currency === 'SOL';
        const n = units(paymentAmount, sol ? 9 : scale);
        if (n > (sol ? BigInt(demo.sol) : demo.wallet)) throw new Error('Недостаточно средств.');
        const to = recipient.trim() ? String(publicKey(recipient, 'Получатель')) : 'Демо-получатель';
        setDemo(previous => ({
          ...previous, wallet: sol ? previous.wallet : previous.wallet - n,
          sol: sol ? previous.sol - Number(n) : previous.sol,
          receipt: sol ? null : { reference: ref, amount: n, recipient: to, timestamp: now() },
          history: [entitlement(sol ? 'Перевод SOL' : 'Платёж', formatUnits(n, sol ? 9 : scale) + (sol ? ' SOL' : ' tKZT')), ...previous.history],
        }));
        done('Платёж записан в симуляции.');
        return;
      }

      const w = signer();
      const to = publicKey(recipient.trim(), 'Получатель');
      setReceipt(null);
      if (currency === 'SOL') {
        const tx = await sendInstructions(conn, w, [solTransfer(w.publicKey, to, paymentAmount)]);
        done('Перевод SOL подтверждён.', tx);
        return;
      }
      const program = await programKey();
      const mint = currency === 'USDC' ? CIRCLE_DEVNET_USDC : assetKey();
      const asset = await getAsset(conn, mint);
      const sent = paymentIxs(program, w.publicKey, to, mint, asset.owner, units(paymentAmount, asset.decimals), ref, newNonce());
      const address = String(sent.receipt);
      try {
        const tx = await sendInstructions(conn, w, sent.instructions);
        setReceiptInput(address);
        done('Платёж с квитанцией подтверждён.', tx);
        const row = await readReceipt(conn, program, sent.receipt).catch(() => null);
        if (row) setReceipt({ ...row, address, decimals: asset.decimals, symbol: asset.symbol, link: receiptLink(program, address) });
      } catch (error) {
        if (error.signature) setReceiptInput(address);
        throw error;
      }
    }, true);
  }

  function findReceipt(event) {
    event.preventDefault();
    perform('Чтение квитанции', async () => {
      const address = publicKey(receiptInput.trim(), 'Receipt PDA');
      const program = await programKey();
      const row = await readReceipt(conn, program, address);
      const asset = await getAsset(conn, publicKey(row.mint));
      setReceipt({ ...row, address: String(address), decimals: asset.decimals, symbol: asset.symbol, link: receiptLink(program, String(address)) });
    });
  }

  function inspect(id) {
    setSignature(id);
    move('inspect');
    setInspection(null);
    perform('Разбор транзакции', async () => { setInspection(await summarizeTransaction(conn, id)); });
  }

  function loadPool(event) {
    event.preventDefault();
    perform('Чтение пула', async () => {
      const { getClmmPool } = await import('./raydium.js');
      setPool(await getClmmPool(conn, publicKey(poolInput.trim(), 'Pool ID')));
    });
  }

  return <div className="app" data-page={route}>
    {drawer && <button className="scrim" aria-label="Закрыть меню" onClick={() => setDrawer(false)} />}
    <aside className={`sidebar ${drawer ? 'open' : ''}`}>
      <button type="button" className="logo-button" onClick={() => move('home')} aria-label="Ayla Vault, обзор"><Logo /><span className="logo-subtitle">THE FUTURE IS ON-CHAIN</span></button>
      <nav aria-label="Разделы">{sections.map(([id, name, Icon]) => <button type="button" key={id}
        className={route === id ? 'active' : ''} aria-current={route === id ? 'page' : undefined} onClick={() => move(id)}>
        <Icon size={19} />{name}
      </button>)}</nav>
      <div className="sidebar-end">
        <div className="sidebar-note"><Sparkles size={15}/><span>DESIGNED FOR<br/><b>THE NEXT WAVE</b></span></div>
        <a href="./defense.html"><CircleHelp size={18} />Материалы защиты</a>
        <div className="network-tile"><Radio size={17} /><div><strong>Solana Devnet</strong><span>Тестовая сеть</span></div></div>
      </div>
    </aside>

    <div className="main-wrap">
      <header className="topbar">
        <button className="icon-button menu-button" onClick={() => setDrawer(!drawer)} aria-label="Меню"><Menu size={20} /></button>
        <div className="top-title"><span className="crumb">Workspace</span><span className="crumb-divider">/</span><span>{sections.find(section => section[0] === route)[1]}</span></div>
        <div className="top-actions">
          <span className="connection-pill"><span className="connection-light"/>{live ? 'DEVNET / LIVE DATA' : 'SANDBOX / DEMO'}</span>
          <div className="mode" aria-label="Режим">
            <button className={!live ? 'selected' : ''} aria-pressed={!live} onClick={() => switchMode(false)}>Демо</button>
            <button className={live ? 'selected' : ''} aria-pressed={live} onClick={() => switchMode(true)}>Devnet</button>
          </div>
          <button className="icon-button theme-toggle" type="button" onClick={() => setTheme(t => t === 'dark' ? 'light' : 'dark')} title={theme === 'dark' ? 'Включить дневную тему' : 'Включить ночную тему'} aria-label={theme === 'dark' ? 'Включить дневную тему' : 'Включить ночную тему'} aria-pressed={theme === 'light'}>
            {theme === 'dark' ? <Sun size={19} /> : <Moon size={19}/>}<span className="theme-button-label">{theme === 'dark' ? 'Light' : 'Dark'}</span>
          </button>
          <button className="icon-button" onClick={openSettings} aria-label="Настройки"><Settings2 size={19} /></button>
          <button className="wallet-button" disabled={Boolean(busy)} onClick={() => perform('Кошелёк', connectWallet)}>
            <Wallet size={17} /><span>{walletKey ? short(walletKey) : 'Кошелёк'}</span><ChevronDown size={14} />
          </button>
        </div>
      </header>
      <main className="main">
        {status && !settingsOpen && <div role={status.error ? 'alert' : 'status'} className={`status ${status.error ? 'error' : ''}`}>
          <div>{status.message} {status.signature && <AccountLink id={status.signature} type="tx" compact />}</div>
          <button className="icon-button" aria-label="Закрыть уведомление" onClick={() => setStatus(null)}><X size={18} /></button>
        </div>}

        {route === 'home' && <>
          <div className="hero">
            <div className="hero-orbit" aria-hidden="true"><span /><span /><span /><i /><b /></div>
            <div className="hero-scene" aria-hidden="true">
              <div className="scene-ring ring-one"/><div className="scene-ring ring-two"/>
              <div className="scene-core"><span className="scene-slab slab-one"/><span className="scene-slab slab-two"/><span className="scene-slab slab-three"/></div>
              <div className="scene-float scene-float-top"><span className="scene-float-dot"/>SOLANA ECOSYSTEM</div>
              <div className="scene-float scene-float-bottom"><ShieldCheck size={13}/> SECURE BY DESIGN</div>
            </div>
            <div className="hero-content">
              <p className="eyebrow"><i />{live ? 'SOLANA / DEVNET' : 'SOLANA / INTERACTIVE SANDBOX'}</p>
              <h1>Finance,<br /><span className="hero-gradient">reimagined.</span></h1>
              <p>Управляй токенами, открывай Vault и отправляй платежи — всё в одном пространстве.</p>
              <div className="hero-tags"><span><span className="tag-star">✦</span> Powered by Solana</span><span>01 / Web3 experience</span></div>
            </div>
            {live ? <button className="hero-button" disabled={Boolean(busy)} onClick={() => perform('Обновление', refresh)}><RefreshCw size={16} />Обновить</button> :
              <button className="hero-button" onClick={() => switchMode(true)}>Открыть Devnet<ArrowRight size={16} /></button>}
          </div>

          {live && !owner && <div className="hint-line">Подключите кошелёк или укажите публичный адрес для просмотра Devnet.<button className="text-button" onClick={openSettings}>Настройки</button></div>}
          {live && owner && !walletKey && <div className="hint-line"><span>Просмотр кошелька <AccountLink id={owner} compact /></span><button className="text-button" onClick={openSettings}>Изменить адрес</button></div>}
          {live && <section className={`vault-health ${data?.inMarket || data?.guardActive ? 'is-locked' : 'is-ready'}`} aria-live="polite">
            <div className="vault-health-icon">{data?.inMarket || data?.guardActive ? <LockKeyhole size={22} /> : <ShieldCheck size={22} />}</div>
            <div className="vault-health-content"><strong>{data?.vault ? (data.inMarket || data.guardActive ? 'Vault · активная стратегия' : 'Vault · готов к операциям') : 'Подключение к Vault Devnet'}</strong>
              <p>{data?.vault ? (data.inMarket || data.guardActive ? 'Депозиты и выводы временно заблокированы контрактом до закрытия позиции и синхронизации.' : 'Депозит и вывод через настоящий Anchor-контракт. Все суммы — учебные токены Devnet.') : 'Читаем актуальное состояние контракта из Solana Devnet.'}</p>
            </div>
            {data?.vault && <span className="vault-health-tag">{data.inMarket ? 'IN MARKET' : data.guardActive ? 'POSITION ACTIVE' : 'IDLE'}</span>}
          </section>}
          <section className="metrics" aria-label="Балансы">
            <Metric label="Баланс Solana" icon={Wallet} value={formatUnits(current?.sol, 9)} currency="SOL" caption={live ? 'Для комиссий Devnet' : 'Тестовый баланс'} />
            <Metric label="Токены в кошельке" icon={Coins} value={formatUnits(current?.wallet, scale)} currency={symbol} caption="Доступно для операций" />
            <Metric label="Резерв Vault" icon={LockKeyhole} value={formatUnits(current?.reserve, scale)} currency={symbol} caption="На токен-аккаунте PDA" />
            <Metric label="Мои доли" icon={Layers3} value={formatUnits(current?.shares, scale)} currency="SHARE" caption="Можно обменять на токены" />
          </section>
          <div className="two-col">
            <section className="card">
              <CardHead icon={LockKeyhole} title="Управление Vault" />
              {live && (!settings.demoMint || !current?.vault) && <div className="setup">
                <button type="button" className="secondary" disabled={Boolean(busy) || !!settings.demoMint} onClick={mintDemo}>Выпустить 20 tKZT</button>
                <button type="button" className="secondary" disabled={Boolean(busy) || !settings.demoMint} onClick={openVault}>Открыть Vault</button>
              </div>}
              {live && !member?.exists && <div className="setup"><p className="muted">Для первого депозита подключите Phantom и создайте UserCard PDA.</p><button type="button" className="secondary" disabled={Boolean(busy) || !walletKey || !current?.vault} onClick={createCard}>Создать UserCard</button></div>}
              <div className="segment" aria-label="Операция">
                <button className={action === 'deposit' ? 'active' : ''} aria-pressed={action === 'deposit'} onClick={() => { setAction('deposit'); setAmount('1'); }}>Депозит</button>
                <button className={action === 'withdraw' ? 'active' : ''} aria-pressed={action === 'withdraw'} onClick={() => { setAction('withdraw'); setAmount('1'); }}>Вывод</button>
              </div>
              <form onSubmit={operate}>
                <label htmlFor="vault-amount">Сумма</label>
                <div className="input-unit"><input id="vault-amount" inputMode="decimal" autoComplete="off" required value={amount} onChange={e => setAmount(e.target.value)} /><span>{action === 'deposit' ? symbol : 'SHARE'}</span></div>
                {live && current?.vault && <p className="muted tiny">{action === 'deposit' ? 'Ты внесёшь TVA и получишь пропорциональное количество SHARE.' : 'Ты сожжёшь SHARE и получишь пропорциональное количество TVA.'} Точная сумма рассчитывается смарт-контрактом.</p>}
                <button className="primary full" disabled={Boolean(busy) || (live && (!current?.vault || !walletKey || !member?.exists || current?.inMarket || current?.guardActive))}>
                  {action === 'deposit' ? <ArrowDownLeft size={18} /> : <ArrowUpRight size={18} />}
                  {busy || (action === 'deposit' ? 'Внести в хранилище' : 'Вывести из хранилища')}
                </button>
              </form>
            </section>
            <section className="card">
              <CardHead icon={Layers3} title="Состав резерва" />
              <BalanceRows data={current} scale={scale} symbol={symbol} live={live} />
              {live && current?.vault && <div className="data-line"><span>Резерв TVB</span><b>{formatUnits(current?.reserveB, 6)} TVB</b></div>}
              {live && current?.vault && <div className="data-line"><span>Учетный баланс TVA</span><b>{formatUnits(current?.recordedTokens, scale)}</b></div>}
              <div className="ratio"><span>Оценка SHARE</span><b>{!live ? `1 SHARE ≈ 1 ${symbol} (демо)` : (current?.supply > 0n ? `${formatUnits((current?.reserve ?? 0n) * 1000000n / current.supply)} ${symbol} / SHARE` : 'Нет выпущенных SHARE')}</b></div>
              {live && current?.vault && <div className="data-line"><span>Vault PDA</span><AccountLink id={current.vault} compact /></div>}
              {live && settings.demoMint && <div className="data-line"><span>{data?.asset?.name || 'Mint'}</span><AccountLink id={settings.demoMint} compact /></div>}
            </section>
          </div>
          <section className="card history-card">
            <CardHead icon={Activity} title="Последние операции"><button className="text-button push" onClick={() => move('inspect')}>Все операции<ArrowRight size={16} /></button></CardHead>
            <History rows={live ? history : demo.history} live={live} compact onSelect={inspect} />
          </section>
          {live && !!current?.tokens?.length && <section className="card">
            <CardHead icon={Coins} title="Токены кошелька" />
            <div className="history-wrap"><table><thead><tr><th>Mint</th><th>Token account</th><th>Баланс</th></tr></thead><tbody>
              {current.tokens.map(token => <tr key={token.address}><td><AccountLink id={token.mint} compact /></td><td><AccountLink id={token.address} compact /></td><td className="mono">{token.uiAmountString}</td></tr>)}
            </tbody></table></div>
          </section>}
        </>}

        {route === 'pay' && <>
          <SectionHeader title="Платежи" detail="Оплата счёта в tKZT или тестовом USDC с проверяемой квитанцией. Здесь же можно отправить тестовый SOL." />
          <div className="two-col">
            <section className="card">
              <CardHead icon={Send} title="Новый платёж" />
              <div className="segment">
                <button className={currency === 'token' ? 'active' : ''} aria-pressed={currency === 'token'} onClick={() => setCurrency('token')}>{live && !data?.asset ? 'tKZT' : symbol}</button>
                <button className={currency === 'USDC' ? 'active' : ''} aria-pressed={currency === 'USDC'} disabled={!live} onClick={() => setCurrency('USDC')}>USDC Devnet</button>
                <button className={currency === 'SOL' ? 'active' : ''} aria-pressed={currency === 'SOL'} onClick={() => setCurrency('SOL')}>SOL</button>
              </div>
              <form className="stack" onSubmit={pay}>
                <label>Получатель<input value={recipient} required={live} placeholder={live ? 'Публичный адрес Solana' : 'Демо-получатель'} onChange={e => setRecipient(e.target.value)} /></label>
                <label>Сумма<input value={paymentAmount} inputMode="decimal" required onChange={e => setPaymentAmount(e.target.value)} /></label>
                {isTokenPayment && <label>Номер счёта<input value={reference} maxLength={40} required onChange={e => setReference(e.target.value)} /><small>Поле записывается в блокчейн. Укажите номер без персональных данных.</small></label>}
                <button className="primary full" disabled={Boolean(busy)}><Send size={17} />{busy || (isTokenPayment ? `Отправить ${paymentSymbol === 'SPL' ? 'токены' : paymentSymbol}` : 'Перевести SOL')}</button>
              </form>
            </section>
            <section className="card">
              <CardHead icon={Fingerprint} title="Квитанция" />
              {displayedReceipt ? <div className="balance-rows">
                <div><span>Счёт</span><b>{displayedReceipt.reference}</b></div>
                <div><span>Сумма</span><b>{formatUnits(displayedReceipt.amount, displayedReceipt.decimals ?? 6)} {displayedReceipt.symbol ?? 'tKZT'}</b></div>
                <div><span>Получатель</span>{live ? <AccountLink id={displayedReceipt.recipient} compact /> : <b>{displayedReceipt.recipient}</b>}</div>
                {live && <><div><span>Отправитель</span><AccountLink id={displayedReceipt.sender} compact /></div>
                  <div><span>Mint</span><AccountLink id={displayedReceipt.mint} compact /></div>
                  <div><span>Receipt PDA</span><AccountLink id={displayedReceipt.address} compact /></div></>}
                <div><span>Дата</span><b>{new Date(displayedReceipt.timestamp * 1000).toLocaleString('ru-RU')}</b></div>
              </div> : <p className="muted">Здесь появится квитанция по токен-платежу.</p>}
              {live && displayedReceipt?.link && <div className="receipt-actions">
                <a className="secondary" href={displayedReceipt.link} target="_blank" rel="noreferrer"><ExternalLink size={16} />Открыть квитанцию по ссылке</a>
              </div>}
              {live && <form className="stack receipt-search" onSubmit={findReceipt}>
                <label>Проверка квитанции<input value={receiptInput} required placeholder="Receipt PDA" onChange={e => setReceiptInput(e.target.value)} /></label>
                <button className="secondary" disabled={Boolean(busy)}><Search size={16} />Найти квитанцию</button>
              </form>}
            </section>
          </div>
        </>}

        {route === 'profile' && <>
          <SectionHeader title="Профиль" detail="Имя и счётчик хранятся в PDA, привязанном к адресу кошелька." />
          <div className="two-col">
            <section className="card"><CardHead icon={Fingerprint} title="On-chain профиль" />
              {displayedProfile?.exists ? <div className="balance-rows"><div><span>Имя</span><b>{displayedProfile.alias}</b></div>
                {live && <div><span>Адрес PDA</span><AccountLink id={String(displayedProfile.address)} compact /></div>}</div> :
                <form className="stack" onSubmit={changeProfile}><label>Имя<input value={alias} required maxLength={32} placeholder="Ваше имя" onChange={e => setAlias(e.target.value)} /></label>
                  <button className="primary" disabled={Boolean(busy)}>{busy || 'Создать профиль'}</button></form>}
            </section>
            <section className="card"><CardHead icon={Activity} title="Anchor Counter" /><div className="counter">{displayedProfile?.counter?.toString() ?? '—'}</div>
              <button className="secondary" disabled={!displayedProfile?.exists || Boolean(busy)} onClick={() => changeProfile(null, true)}>Увеличить на 1</button></section>
          </div>
          <section className="card member-card">
            <CardHead icon={Wallet} title="08 · UserCard PDA внутри Vault" />
            {live ? (member?.exists ? <div className="balance-rows">
              <div><span>UserCard PDA</span><AccountLink id={String(member.address)} compact /></div>
              <div><span>Всего внесено</span><b>{formatUnits(member.deposited)} {symbol}</b></div>
              <div><span>SHARE на карточке</span><b>{formatUnits(member.shares)} SHARE</b></div>
            </div> : <div className="setup"><p className="muted">Карточка создаётся один раз до первого депозита. Для создания подключите Phantom.</p><button className="primary" type="button" disabled={Boolean(busy) || !walletKey || !current?.vault} onClick={createCard}>Создать UserCard PDA</button></div>) : <div className="balance-rows">
              <div><span>Пользователь</span><b>{demo.profile?.alias || 'Demo wallet'}</b></div>
              <div><span>Доли в Vault</span><b>{formatUnits(demo.shares)} SHARE</b></div>
              <div><span>Резерв токена A</span><b>{formatUnits(demo.reserve)} tKZT</b></div>
              <div><span>Режим</span><b>Симуляция карточки</b></div>
            </div>}
          </section>
        </>}

        {route === 'inspect' && <>
          <SectionHeader title="Транзакции" detail="История Devnet и разбор аккаунтов, инструкций и CPI." />
          <section className="card history-card">
            <CardHead icon={Activity} title="История" />
            {live && <div className="segment activity-segment"><button className={historyTab === 'wallet' ? 'active' : ''} onClick={() => setHistoryTab('wallet')}>Кошелёк</button>
              <button className={historyTab === 'program' ? 'active' : ''} onClick={() => setHistoryTab('program')}>Программа</button></div>}
            <History rows={displayedHistory} live={live} onSelect={inspect} />
          </section>
          <section className="card">
            <CardHead icon={Search} title="Transaction Detective" />
            <form className="search-form" onSubmit={e => { e.preventDefault(); inspect(signature.trim()); }}>
              <label className="sr-only" htmlFor="tx-signature">Подпись Devnet</label><input id="tx-signature" value={signature} onChange={e => setSignature(e.target.value)} placeholder="Подпись реальной транзакции Devnet" required />
              <button className="primary" disabled={Boolean(busy)}><Search size={17} />Разобрать</button>
            </form>
            {inspection && <div className="inspect-details">
              <div className="ratio"><span>Слот {inspection.slot} · {inspection.ok ? 'Успешно' : 'Отклонена'}</span><b>{inspection.fee} SOL</b><AccountLink id={inspection.id} type="tx" compact /></div>
              <h3>Внешние инструкции</h3><ul className="chain-list">{inspection.outer.map((ix, i) => <li key={i}><span>{ix.program} · {ix.type}</span><AccountLink id={ix.programId} compact />{ix.accounts.length > 0 && <small>{ix.accounts.map(key => short(key)).join(', ')}</small>}</li>)}</ul>
              <h3>Внутренние инструкции (CPI)</h3>
              {inspection.inner.length ? <ul className="chain-list">{inspection.inner.map((ix, i) => <li key={i}><span>№ {ix.index + 1} · {ix.program} · {ix.type}</span><AccountLink id={ix.programId} compact /></li>)}</ul> : <p className="muted">Внутренних инструкций нет.</p>}
              <h3>Аккаунты</h3><ul className="chain-list">{inspection.accounts.map(a => <li key={a.key}><AccountLink id={a.key} compact /><span>{a.signer ? 'Подписант · ' : ''}{a.writable ? 'Запись' : 'Чтение'}</span></li>)}</ul>
              <details><summary>Логи программы</summary><pre>{inspection.logs.join('\n')}</pre></details>
            </div>}
          </section>
        </>}

        {route === 'strategy' && live && <>
          <SectionHeader title="Raydium Strategy · Devnet" detail="Реальные состояния Anchor Vault и подтверждённые операции Raydium CLMM. Административные действия доступны через проверенные WSL-скрипты." />
          <section className="card live-strategy-banner">
            <CardHead icon={ShieldCheck} title="Статус стратегии" />
            <div className="strategy-summary">
              <div><small>Vault PDA</small><AccountLink id={data?.vault} compact /></div>
              <div><small>Режим средств</small><strong>{data?.vault ? data.inMarket ? 'IN MARKET · вывод закрыт' : 'IDLE · вывод доступен' : 'Загрузка состояния'}</strong></div>
              <div><small>PositionGuard</small><strong>{data?.guardExists ? data.guardActive ? 'ACTIVE · NFT открыт' : 'INACTIVE · позиция закрыта' : 'Ещё не создан'}</strong></div>
              <div><small>Резерв TVA</small><strong>{formatUnits(data?.reserve, 6)} TVA</strong></div>
              <div><small>Резерв TVB</small><strong>{formatUnits(data?.reserveB, 6)} TVB</strong></div>
              <div><small>SHARE Supply</small><strong>{formatUnits(data?.supply, 6)} SHARE</strong></div>
            </div>
            {data?.positionNft && <div className="data-line"><span>NFT открытой позиции</span><AccountLink id={data.positionNft} compact /></div>}
            <p className="muted tiny">Данные считываются из Solana Devnet. Нажми «Обновить» для актуализации. Админские Swap/Open/Close специально не выполняются из браузера: скрипты в WSL проверяют все аккаунты и ограничения.</p>
            <button className="secondary" disabled={Boolean(busy)} onClick={() => perform('Обновление стратегии', refresh)}><RefreshCw size={16}/>Обновить данные Devnet</button>
          </section>
          <div className="two-col">
            <section className="card"><CardHead icon={Layers3} title="Наш Raydium CLMM-пул" />
              <p className="muted">Пара TVB / TVA · Devnet · tick spacing 60. Пул создан и используется контрактом Ayla Vault.</p>
              <div className="data-line"><span>Pool ID</span><AccountLink id={settings.raydiumPool} compact /></div>
              <div className="data-line"><span>Token A</span><AccountLink id={settings.demoMint} compact /></div>
              <div className="data-line"><span>Token B</span><AccountLink id={String(data?.tokenB || '7R6eC8XnDyoGemLg6WcHpEKfBdFoUzKJwrwrHM2CBh59')} compact /></div>
              <button className="secondary" onClick={() => move('pool')}>Инспектор пула <ArrowRight size={16}/></button>
            </section>
            <section className="card"><CardHead icon={Activity} title="Проверенные транзакции" />
              <div className="proof-links">
                <div><span>Week 12 · Swap CPI + sync</span><AccountLink id="3ZurEkkkMYvYpBjdnVtBStYJ8Pvj9fGP6fJAVGJ8XYsj3KjuSMtyshDayKffsg5AhiUztXEb4r2wgHUXiRhR42id" type="tx" compact /></div>
                <div><span>Week 13 · Open Position</span><AccountLink id="3SVUEfsbLfCfqExnfKnNCgVWRJWy9dcGQtUdvo6MVNuAEzDPcJWsEBR6bioDczNC1365PaBHsgFmeSq2QLAHuLQi" type="tx" compact /></div>
                <div><span>Week 13 · Decrease Liquidity</span><AccountLink id="4KYeShFD6bxw9HxBw8xgAGbpr1YqBhVRUBxo27MBto6CYAB33vTxE3MmpigT4QYaAi2mKGMMEvJBJR2sjhmZz1p1" type="tx" compact /></div>
                <div><span>Week 13 · Close Position</span><AccountLink id="4YgtyWzx9Fj5zdKKaCkpT5qJSJRacZurtJqEQrULXCFygeXozjSL7whveG5jH5egRUvsv4KrFfJEyDPbV9xALgou" type="tx" compact /></div>
              </div>
              <p className="muted tiny">Исторические подтверждения Devnet, не текущие результаты обмена и не обещание доходности.</p>
            </section>
          </div>
        </>}

        {route === 'strategy' && !live && <>
          <SectionHeader title="Swap & CLMM Positions" detail="Недели 11–13 · Создание пула, swap из Vault, позиции ликвидности и комиссии. Честная учебная симуляция." />
          <div className="clmm-workflow-intro">
            <span className="pill">{live ? 'DEVNET · только чтение' : 'DEMO · без транзакций'}</span>
            <b>Последовательность: Pool → Swap → Open → Fees → Close</b>
            <p>{live ? 'Управление Vault через Raydium CPI требует сборки и проверки обновлённой on-chain программы. Здесь нельзя отправить неподтверждённый swap как реальный.' : 'Каждая кнопка меняет демонстрационные балансы и историю. Математика упрощена для защиты фронтенда: это НЕ котировка Raydium и НЕ реальные комиссии.'}</p>
          </div>
          <div className="clmm-metrics">
            <Metric label="Свободный Vault · Token A" icon={Coins} value={live ? '—' : formatUnits(demo.reserve)} currency="tKZT" caption="Доступно до размещения в пул" />
            <Metric label="Свободный Vault · Token B" icon={Coins} value={live ? '—' : formatUnits(demo.clmm.bReserve)} currency="tUSD" caption="Получено после swap" />
            <Metric label="Комиссии · Token A" icon={Activity} value={live ? '—' : formatUnits(demo.clmm.pendingFeeA)} currency="tKZT" caption="К сбору (симуляция)" />
            <Metric label="Комиссии · Token B" icon={Activity} value={live ? '—' : formatUnits(demo.clmm.pendingFeeB)} currency="tUSD" caption="К сбору (симуляция)" />
          </div>
          <div className="two-col clmm-steps">
            <section className="card clmm-card">
              <CardHead icon={Layers3} title="11 · Создание CLMM-пула" />
              <p className="muted">Пара tKZT / tUSD, исходная цена 1.0000, шаг тика 10. В Devnet пул создаётся отдельно через Raydium SDK.</p>
              <div className="clmm-pair"><strong>tKZT <span>↔</span> tUSD</strong><span>0.30% · демо-комиссия</span></div>
              <button className="primary full" disabled={live || demo.clmm.poolCreated || Boolean(busy)} onClick={e => performClmm(e,'pool')}>
                <Layers3 size={17} />{demo.clmm.poolCreated ? 'Демо-пул создан' : 'Создать демо-пул'}</button>
            </section>
            <section className="card clmm-card">
              <CardHead icon={ArrowRight} title="12 · Swap токенов Vault" />
              <p className="muted">Списываем свободный резерв Vault, получаем другой тестовый токен. Реальная версия требует подписанного Raydium CPI.</p>
              <form className="stack" onSubmit={e=>performClmm(e,'swap')}>
                <label>Направление обмена<select value={swapDirection} onChange={e=>setSwapDirection(e.target.value)}><option value="AtoB">tKZT → tUSD</option><option value="BtoA">tUSD → tKZT</option></select></label>
                <label>Количество входного токена<input value={swapAmount} inputMode="decimal" onChange={e=>setSwapAmount(e.target.value)}/></label>
                <button className="primary full" disabled={live || !demo.clmm.poolCreated || Boolean(busy) || Boolean(demo.clmm.position)}><ArrowRight size={17}/>Выполнить демо-swap</button>
              </form>
            </section>
            <section className="card clmm-card">
              <CardHead icon={LockKeyhole} title="13 · Открытие CLMM-позиции" />
              <p className="muted">Укажи диапазон цены и зарезервируй оба токена. В рабочем контракте позиция и NFT должны принадлежать Vault PDA.</p>
              <form className="stack" onSubmit={e=>performClmm(e,'open')}>
                <div className="clmm-form-grid">
                  <label>tKZT<input value={positionAmountA} inputMode="decimal" onChange={e=>setPositionAmountA(e.target.value)}/></label>
                  <label>tUSD<input value={positionAmountB} inputMode="decimal" onChange={e=>setPositionAmountB(e.target.value)}/></label>
                  <label>Цена от<input value={lowerPrice} inputMode="decimal" onChange={e=>setLowerPrice(e.target.value)}/></label>
                  <label>Цена до<input value={upperPrice} inputMode="decimal" onChange={e=>setUpperPrice(e.target.value)}/></label>
                </div>
                <button className="primary full" disabled={live || !demo.clmm.poolCreated || Boolean(demo.clmm.position) || Boolean(busy)}>Открыть демо-позицию</button>
              </form>
            </section>
            <section className="card clmm-card">
              <CardHead icon={Activity} title="13 · Комиссии и закрытие" />
              {demo.clmm.position && !live ? <div className="position-status"><strong>Активная позиция</strong><span>Диапазон: {demo.clmm.position.lower} — {demo.clmm.position.upper}</span><span>В позиции: {formatUnits(demo.clmm.position.amountA)} tKZT + {formatUnits(demo.clmm.position.amountB)} tUSD</span></div> : <p className="muted">Открытой демо-позиции нет. Сначала выполни шаг «Открыть».</p>}
              <div className="clmm-button-stack">
                <button className="secondary full" disabled={live || !demo.clmm.position || Boolean(busy)} onClick={e=>performClmm(e,'trades')}>Смоделировать сделки и комиссии</button>
                <button className="secondary full" disabled={live || !demo.clmm.position || Boolean(busy)} onClick={e=>performClmm(e,'collect')}>Собрать комиссии (DEMO)</button>
                <button className="primary full" disabled={live || !demo.clmm.position || Boolean(busy)} onClick={e=>performClmm(e,'close')}>Закрыть позицию (DEMO)</button>
              </div>
              <p className="muted tiny">Собрано за сценарий: {formatUnits(demo.clmm.claimedFeeA)} tKZT · {formatUnits(demo.clmm.claimedFeeB)} tUSD. Не является доходностью или рыночным прогнозом.</p>
            </section>
          </div>
          <section className="card clmm-roadmap">
            <CardHead icon={ShieldCheck} title="Соответствие ТЗ · 8–14 недели" />
            <div className="weekline">
              {[
                [8,'Vault + карточка PDA'],[9,'Deposit + shares'],[10,'Withdraw CPI'],[11,'Создать CLMM-пул'],
                [12,'Swap через Vault'],[13,'Open / Fees / Close'],[14,'React Web MVP'],
              ].map(([week,label])=><div className="weekstep" key={week}><span>{week}</span><strong>{label}</strong></div>)}
            </div>
            <p className="muted">Готовый интерфейс ≠ законченная on-chain интеграция. Для сдачи всех недель потребуются подписи реальных Devnet транзакций. Точный чек-лист — docs/NEW_TZ_8_14.md.</p>
          </section>
        </>}

        {route === 'pool' && <>
          <SectionHeader title="Raydium CLMM" detail="On-chain параметры пула концентрированной ликвидности в Solana Devnet." />
          <div className="two-col">
            <section className="card"><CardHead icon={Layers3} title="Инспектор пула" />
              <form className="stack" onSubmit={loadPool}><label>Pool ID<input value={poolInput} required placeholder="Адрес пула Raydium Devnet" onChange={e => setPoolInput(e.target.value)} /></label>
                <button className="primary" disabled={Boolean(busy)}><Search size={17} />{busy || 'Прочитать пул'}</button></form>
              <div className="data-line"><span>Программа CLMM</span><AccountLink id={String(CLMM)} compact /></div>
            </section>
            <section className="card"><CardHead icon={Layers3} title="Параметры пула" />
              {pool ? <div className="balance-rows">
                <div><span>Пул</span><AccountLink id={pool.id} compact /></div>
                <div><span>Mint A</span><AccountLink id={pool.mintA} compact /></div>
                <div><span>Mint B</span><AccountLink id={pool.mintB} compact /></div>
                <div><span>Шаг тика</span><b>{pool.tickSpacing}</b></div>
                <div><span>Текущий тик</span><b>{pool.tick}</b></div>
                <div><span>Активная ликвидность</span><b className="mono">{pool.liquidity}</b></div>
                <div><span>Цена B за A</span><b>{pool.price}</b></div>
              </div> : <p className="muted">Введите Pool ID для просмотра токенов, цены и активной ликвидности.</p>}
            </section>
          </div>
        </>}

        <footer><span><span className="footer-glow">✦</span> AYLA VAULT <span className="footer-dot">•</span> BUILT ON SOLANA DEVNET</span><span>{live ? 'ON-CHAIN / DEVNET' : 'INTERACTIVE SANDBOX'} <span className="footer-dot">·</span> © 2026</span></footer>
      </main>
    </div>

    {settingsOpen && <div className="dialog-backdrop" onClick={() => setSettingsOpen(false)}>
      <section className="dialog card" role="dialog" aria-modal="true" aria-label="Настройки Devnet" onClick={e => e.stopPropagation()}>
        <CardHead icon={Settings2} title="Настройки Devnet"><button className="icon-button push" aria-label="Закрыть" onClick={() => setSettingsOpen(false)}><X size={20} /></button></CardHead>
        {status?.error && <div className="status error" role="alert">{status.message}</div>}
        <form className="stack" onSubmit={saveSettings}>
          {[
            ['address', 'Публичный адрес кошелька', 'Адрес Playground для просмотра'],
            ['programId', 'Program ID Ayla', 'Адрес развёрнутой программы'],
            ['demoMint', 'Основной Mint (TVA)', 'Адрес SPL или Token-2022'],
            ['raydiumPool', 'Адрес пула Raydium', 'Необязательное поле'],
            ['rpc', 'Devnet RPC', DEVNET_RPC],
          ].map(([key, label, placeholder]) => <label key={key}>{label}<input autoFocus={key === 'address'} autoComplete="off" value={draft[key]} placeholder={placeholder} onChange={e => setDraft(prev => ({ ...prev, [key]: e.target.value }))} /></label>)}
          <button className="primary full">Сохранить и открыть Devnet</button>
        </form>
      </section>
    </div>}
  </div>;
}

createRoot(document.getElementById('root')).render(<App />);
