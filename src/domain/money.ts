export interface MoneyOptions {
  allowNegative?: boolean;
}

export class Money {
  private constructor(
    readonly amount: number,
    readonly currency: string,
  ) {}

  static of(amount: number, currency: string): Money {
    if (!Number.isFinite(amount)) {
      throw new Error("Money amount must be a finite number");
    }
    if (!Number.isInteger(amount)) {
      throw new Error("Money must be expressed in whole minor units");
    }
    if (!/^[a-zA-Z]{3}$/.test(currency)) {
      throw new Error("Currency must be a 3-letter ISO 4217 code");
    }
    return new Money(amount, currency.toUpperCase());
  }

  private assertSameCurrency(other: Money): void {
    if (this.currency !== other.currency) {
      throw new Error(
        `Currency mismatch: ${this.currency} vs ${other.currency}`,
      );
    }
  }

  add(other: Money): Money {
    this.assertSameCurrency(other);
    return Money.of(this.amount + other.amount, this.currency);
  }

  subtract(other: Money, options: MoneyOptions = {}): Money {
    this.assertSameCurrency(other);
    const result = this.amount - other.amount;
    if (result < 0 && !options.allowNegative) {
      throw new Error("Money cannot go negative");
    }
    return Money.of(result, this.currency);
  }

  multiply(quantity: number): Money {
    if (!Number.isInteger(quantity) || quantity < 0) {
      throw new Error("Quantity must be a whole number >= 0");
    }
    return Money.of(this.amount * quantity, this.currency);
  }

  /** Tax on this net amount: net times rate divided by 10000, rounded half away from zero to the minor
   *  unit, in integer arithmetic. The rate is in basis points (1900 is 19 percent). */
  taxAt(rateBps: number): Money {
    if (!Number.isInteger(rateBps) || rateBps < 0 || rateBps > 10_000) {
      throw new Error("Tax rate must be a whole number of basis points from 0 to 10000");
    }
    const scaled = Math.abs(this.amount) * rateBps + 5_000;
    if (!Number.isSafeInteger(scaled)) throw new Error("Amount is out of range for a tax calculation");
    const tax = Math.floor(scaled / 10_000);
    return Money.of(this.amount < 0 && tax > 0 ? -tax : tax, this.currency);
  }

  equals(other: Money): boolean {
    return this.amount === other.amount && this.currency === other.currency;
  }

  isLessThanOrEqual(other: Money): boolean {
    this.assertSameCurrency(other);
    return this.amount <= other.amount;
  }
}

/** Largest amount a Postgres integer column holds, in minor units. */
export const MAX_MINOR_AMOUNT = 2_147_483_647;

/** Decimal places of a currency's minor unit (2 for EUR, 0 for JPY, 3 for KWD). */
export function currencyDigits(currency: string): number {
  return new Intl.NumberFormat("en-US", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
}

export type AmountParse = { ok: true; minor: number } | { ok: false; reason: "format" | "decimals" | "range" };

/** What a person types ("500", "500.00") to integer minor units, exactly (no floats).
 *  Digits and one optional decimal point only: no sign, separators or exponent. Rejects more
 *  decimals than the currency has, zero (unless allowed) and anything above the integer cap. */
export function parseMajorAmount(input: string, currency: string, options: { allowZero?: boolean } = {}): AmountParse {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(input.trim());
  if (!match) return { ok: false, reason: "format" };
  const digits = currencyDigits(currency);
  const fraction = match[2] ?? "";
  if (fraction.length > digits) return { ok: false, reason: "decimals" };
  const minorText = (match[1] + fraction.padEnd(digits, "0")).replace(/^0+(?=\d)/, "");
  const minor = minorText.length > 10 ? Infinity : Number(minorText);
  if (minor > MAX_MINOR_AMOUNT || (minor === 0 && !options.allowZero)) return { ok: false, reason: "range" };
  return { ok: true, minor };
}
