/**
 * AYLA VAULT / EDUCATIONAL CLMM SIMULATOR.
 * Nothing here sends a transaction, creates an on-chain pool or earns real fees.
 * Amounts are six-decimal token base units represented by BigInt.
 * This is a deliberately simplified accounting walkthrough, NOT Raydium math.
 */
const BPS = 10_000n;
export const DEMO_FEE_BPS = 30n;
export const initialClmm = () => ({
  poolCreated: false,
  mintA: 'tKZT', mintB: 'tUSD', feeBps: DEMO_FEE_BPS,
  tickSpacing: 10, tick: 0, price: '1.0000',
  bReserve: 0n, position: null,
  pendingFeeA: 0n, pendingFeeB: 0n,
  claimedFeeA: 0n, claimedFeeB: 0n,
  tradesSimulated: 0, swapCount: 0,
});

function requirePositive(value, name) {
  if (typeof value !== 'bigint' || value <= 0n) throw new Error(`${name}: укажите положительное количество.`);
  return value;
}
function history(state, label, amount) {
  return [{ label, amount, blockTime: Date.now() / 1000, simulated: true }, ...state.history];
}

export function demoCreatePool(state) {
  if (state.clmm.poolCreated) throw new Error('Демо-пул уже создан.');
  return { ...state, clmm: { ...state.clmm, poolCreated: true }, history: history(state, 'CLMM: демо-пул', 'tKZT / tUSD') };
}

/** Swap A -> B or B -> A with a flat 30bps educational fee and 1:1 demo price. */
export function demoSwap(state, amount, direction = 'AtoB') {
  requirePositive(amount, 'Swap');
  if (!state.clmm.poolCreated) throw new Error('Сначала создай демо-пул.');
  if (state.clmm.position) throw new Error('Закрой позицию, прежде чем проводить обратный обмен.');
  if (!['AtoB', 'BtoA'].includes(direction)) throw new Error('Неизвестное направление обмена.');
  const swapA = direction === 'AtoB';
  if (amount > (swapA ? state.reserve : state.clmm.bReserve)) throw new Error('Недостаточно свободных токенов Vault.');
  const received = amount * (BPS - DEMO_FEE_BPS) / BPS;
  if (received <= 0n) throw new Error('Слишком маленькая сумма обмена.');
  return {
    ...state,
    reserve: state.reserve + (swapA ? -amount : received),
    clmm: {
      ...state.clmm,
      bReserve: state.clmm.bReserve + (swapA ? received : -amount),
      swapCount: state.clmm.swapCount + 1,
    },
    history: history(state, `CLMM: демонстрационный swap ${swapA ? 'A→B' : 'B→A'}`, `${(Number(amount) / 1e6).toFixed(3)}`),
  };
}

export function demoOpenPosition(state, amountA, amountB, lower, upper) {
  requirePositive(amountA, 'Token A');
  requirePositive(amountB, 'Token B');
  if (!state.clmm.poolCreated) throw new Error('Сначала создай демо-пул.');
  if (state.clmm.position) throw new Error('Позиция уже открыта.');
  if (!Number.isFinite(lower) || !Number.isFinite(upper) || lower >= upper || lower <= 0) {
    throw new Error('Укажите корректный диапазон: нижняя цена меньше верхней и больше 0.');
  }
  if (!(lower <= 1 && upper >= 1)) throw new Error('Для этого примера текущая цена 1 должна быть внутри диапазона.');
  if (amountA > state.reserve || amountB > state.clmm.bReserve) throw new Error('Недостаточно токенов Vault для позиции.');
  return {
    ...state,
    reserve: state.reserve - amountA,
    clmm: {
      ...state.clmm,
      bReserve: state.clmm.bReserve - amountB,
      position: { amountA, amountB, lower, upper, openedAt: Date.now(), owner: 'Vault PDA · демонстрация' },
    },
    history: history(state, 'CLMM: позиция открыта (демо)', `${lower} — ${upper}`),
  };
}

export function demoAccrueFees(state) {
  if (!state.clmm.position) throw new Error('Для начисления комиссий сначала открой позицию.');
  // Simulates external swap activity inside the pool, not protocol fee calculation.
  const deltaA = 12_000n; // 0.012 token A
  const deltaB = 8_000n;  // 0.008 token B
  return {
    ...state,
    clmm: {
      ...state.clmm, pendingFeeA: state.clmm.pendingFeeA + deltaA,
      pendingFeeB: state.clmm.pendingFeeB + deltaB,
      tradesSimulated: state.clmm.tradesSimulated + 1,
    },
    history: history(state, 'CLMM: торговая активность (симуляция)', 'test trades'),
  };
}

export function demoCollectFees(state) {
  if (!state.clmm.position) throw new Error('Сначала открой позицию.');
  const a = state.clmm.pendingFeeA, b = state.clmm.pendingFeeB;
  if (a === 0n && b === 0n) throw new Error('Комиссии ещё не накопились. Сначала смоделируй сделки.');
  return {
    ...state,
    reserve: state.reserve + a,
    clmm: {
      ...state.clmm, bReserve: state.clmm.bReserve + b,
      pendingFeeA: 0n, pendingFeeB: 0n,
      claimedFeeA: state.clmm.claimedFeeA + a,
      claimedFeeB: state.clmm.claimedFeeB + b,
    },
    history: history(state, 'CLMM: комиссии собраны (демо)', '+fees'),
  };
}

export function demoClosePosition(state) {
  if (!state.clmm.position) throw new Error('Нет открытой позиции.');
  const position = state.clmm.position;
  // Closing in this walkthrough also settles pending fees; real Raydium execution may need several instructions.
  const a = position.amountA + state.clmm.pendingFeeA;
  const b = position.amountB + state.clmm.pendingFeeB;
  return {
    ...state,
    reserve: state.reserve + a,
    clmm: {
      ...state.clmm,
      bReserve: state.clmm.bReserve + b,
      position: null,
      claimedFeeA: state.clmm.claimedFeeA + state.clmm.pendingFeeA,
      claimedFeeB: state.clmm.claimedFeeB + state.clmm.pendingFeeB,
      pendingFeeA: 0n, pendingFeeB: 0n,
    },
    history: history(state, 'CLMM: позиция закрыта (демо)', 'close'),
  };
}
