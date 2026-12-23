/** Exact decimal arithmetic for invoice amounts: integers scaled to 10^-8, no floating point. */

const SCALE = 8;
const UNIT = 10n ** BigInt(SCALE);
const DECIMAL = /^[+-]?(\d+(\.\d*)?|\.\d+)$/;

export const CENT = UNIT / 100n;
export const ONE = UNIT;

export function toAmount(raw: string | undefined): bigint | null {
  const value = raw?.trim();
  if (!value || !DECIMAL.test(value)) return null;
  const [int, decimals = ""] = value.replace(/^[+-]/, "").split(".");
  // A backward scan: a regex anchored at the end is quadratic on a long run of zeros.
  let length = decimals.length;
  while (length > 0 && decimals[length - 1] === "0") length--;
  const frac = decimals.slice(0, length);
  if (frac.length > SCALE) return null;
  const abs = BigInt(int + frac.padEnd(SCALE, "0"));
  return value.startsWith("-") ? -abs : abs;
}

export const abs = (value: bigint): bigint => (value < 0n ? -value : value);

export const sum = (values: bigint[]): bigint => values.reduce((total, v) => total + v, 0n);

/** Rounds to the cent, half up, like round() in the official Schematron. */
export function roundToCent(value: bigint): bigint {
  return roundRatio(value, 1n);
}

/** Rounds `numerator / denominator` to the cent in one step, so that no digit is lost before rounding. */
function roundRatio(numerator: bigint, denominator: bigint): bigint {
  const step = CENT * denominator;
  const shifted = numerator + step / 2n;
  let quotient = shifted / step;
  if (shifted % step < 0n) quotient -= 1n;
  return quotient * CENT;
}

/** VAT for a taxable base and a rate in percent, rounded to the cent. */
export function vatOf(basis: bigint, rate: bigint): bigint {
  return roundRatio(basis * rate, 100n * UNIT);
}

export function formatAmount(value: bigint): string {
  const digits = abs(value).toString().padStart(SCALE + 1, "0");
  const frac = digits.slice(-SCALE).replace(/0+$/, "").padEnd(2, "0");
  return `${value < 0n ? "-" : ""}${digits.slice(0, -SCALE)}.${frac}`;
}
