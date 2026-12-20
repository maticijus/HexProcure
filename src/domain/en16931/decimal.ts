/** A decimal on bigint: value = n / 10^s. The scale is kept as written, so fractionDigits tells
 *  how many digits the text had after the point. No float is involved anywhere. */
export interface Decimal {
  readonly n: bigint;
  readonly s: number;
}

export const MAX_DECIMAL_CHARACTERS = 40;
const SHAPE = /^([+-]?)(\d*)(?:\.(\d*))?$/;
const ZERO = BigInt(0);
const ONE = BigInt(1);
const TWO = BigInt(2);

const pow10 = (exp: number): bigint => BigInt(`1${"0".repeat(exp)}`);

/** null for anything but an optional sign, digits and one optional point (with a digit on at least one
 *  side of it), and for more than 40 characters. */
export function parse(text: string): Decimal | null {
  if (text.length > MAX_DECIMAL_CHARACTERS) return null;
  const match = SHAPE.exec(text);
  if (!match) return null;
  const [, sign, whole, fraction = ""] = match;
  if (whole === "" && fraction === "") return null;
  const n = BigInt(`${whole}${fraction}` || "0");
  return { n: sign === "-" ? -n : n, s: fraction.length };
}

function align(a: Decimal, b: Decimal): [bigint, bigint, number] {
  const s = Math.max(a.s, b.s);
  return [a.n * pow10(s - a.s), b.n * pow10(s - b.s), s];
}

export function add(a: Decimal, b: Decimal): Decimal {
  const [x, y, s] = align(a, b);
  return { n: x + y, s };
}

export function sub(a: Decimal, b: Decimal): Decimal {
  const [x, y, s] = align(a, b);
  return { n: x - y, s };
}

export function mul(a: Decimal, b: Decimal): Decimal {
  return { n: a.n * b.n, s: a.s + b.s };
}

export function cmp(a: Decimal, b: Decimal): -1 | 0 | 1 {
  const [x, y] = align(a, b);
  return x < y ? -1 : x > y ? 1 : 0;
}

export function abs(a: Decimal): Decimal {
  return a.n < ZERO ? { n: -a.n, s: a.s } : a;
}

export function fractionDigits(a: Decimal): number {
  return a.s;
}

function floorDiv(a: bigint, b: bigint): bigint {
  const q = a / b;
  return a % b !== ZERO && a < ZERO !== b < ZERO ? q - ONE : q;
}

/** Rounds to `digits` fraction digits; a half goes toward positive infinity, as XPath round does. */
export function roundHalfUp(a: Decimal, digits: number): Decimal {
  if (!Number.isInteger(digits) || digits < 0) throw new RangeError("digits must be a non-negative integer");
  if (a.s <= digits) return { n: a.n * pow10(digits - a.s), s: digits };
  const divisor = pow10(a.s - digits);
  return { n: floorDiv(TWO * a.n + divisor, TWO * divisor), s: digits };
}

/** The text of a decimal, with its scale. For tests and debugging. */
export function format(a: Decimal): string {
  const digits = (a.n < ZERO ? -a.n : a.n).toString().padStart(a.s + 1, "0");
  const point = digits.length - a.s;
  return `${a.n < ZERO ? "-" : ""}${digits.slice(0, point)}${a.s > 0 ? `.${digits.slice(point)}` : ""}`;
}
