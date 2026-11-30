export const U64_MAX = (1n << 64n) - 1n;

export function units(value, decimals = 6) {
  const [integer, fraction = ''] = String(value).trim().replace(',', '.').split('.');
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255 ||
      !/^\d+(?:\.\d+)?$/.test(String(value).trim().replace(',', '.')) || fraction.length > decimals) {
    throw new Error(`Введите положительную сумму, до ${decimals} знаков после запятой.`);
  }
  const result = BigInt(integer + fraction.padEnd(decimals, '0'));
  if (result < 1n || result > U64_MAX) throw new Error('Сумма выходит за допустимый диапазон.');
  return result;
}

export function formatUnits(value, decimals = 6) {
  if (value == null) return '—';
  const digits = BigInt(value).toString();
  if (decimals === 0) return digits;
  const padded = digits.padStart(decimals + 1, '0');
  const fraction = padded.slice(-decimals).replace(/0+$/, '');
  return padded.slice(0, -decimals) + (fraction ? '.' + fraction : '');
}

export function bytes(value, limit, field) {
  if (!value.trim() || new TextEncoder().encode(value).length > limit) {
    throw new Error(`${field}: от 1 до ${limit} байт UTF-8.`);
  }
  return value.trim();
}
