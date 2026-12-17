import { Money } from "./money";

export interface TaxableLine {
  quantity: number;
  unitPriceMinor: number;
  amountMinor?: number | null;
  /** Basis points. null or undefined means the rate is unknown, which is not the same as 0. */
  taxRateBps?: number | null;
}

export interface InvoiceTaxSummary {
  netMinor: number;
  /** Per input line; null where that line has no rate. */
  lineTaxMinor: (number | null)[];
  /** null, with gross and difference, as soon as one line has no rate. */
  taxMinor: number | null;
  grossMinor: number | null;
  /** Stated tax minus computed tax. null when either is unknown. */
  differenceMinor: number | null;
}

/** What one invoice line bills: amountMinor counts on SERVICE lines only (matching checks it nowhere else). */
export function billingNetMinor(line: {
  kind: string | null;
  quantity: number;
  unitPriceMinor: number;
  amountMinor: number | null;
}): number {
  return line.kind === "SERVICE" && line.amountMinor !== null ? line.amountMinor : line.quantity * line.unitPriceMinor;
}

export function invoiceTaxSummary(
  lines: TaxableLine[],
  currency: string,
  statedTaxMinor: number | null | undefined,
): InvoiceTaxSummary {
  let net = Money.of(0, currency);
  const lineTaxMinor = lines.map((l) => {
    const lineNet = Money.of(l.amountMinor ?? l.quantity * l.unitPriceMinor, currency);
    net = net.add(lineNet);
    return l.taxRateBps === null || l.taxRateBps === undefined ? null : lineNet.taxAt(l.taxRateBps).amount;
  });
  const known = lineTaxMinor.every((t) => t !== null);
  const taxMinor = known ? (lineTaxMinor as number[]).reduce((sum, t) => sum + t, 0) : null;
  return {
    netMinor: net.amount,
    lineTaxMinor,
    taxMinor,
    grossMinor: taxMinor === null ? null : net.amount + taxMinor,
    differenceMinor: taxMinor === null || statedTaxMinor === null || statedTaxMinor === undefined ? null : statedTaxMinor - taxMinor,
  };
}

export type PercentParse = { ok: true; bps: number } | { ok: false };

/** A typed percent ("19", "7.5", "0.05") to basis points, exactly (no floats).
 *  Digits and one optional decimal point with one or two decimals; 0 to 100. */
export function parsePercentToBps(input: string): PercentParse {
  const match = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(input.trim());
  if (!match) return { ok: false };
  const bps = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0") || "0");
  return bps > 10_000 ? { ok: false } : { ok: true, bps };
}

/** Basis points as a percent for display: 1900 is "19%", 750 is "7.5%", 5 is "0.05%". */
export function formatBps(bps: number): string {
  const whole = Math.floor(bps / 100);
  const fraction = String(bps % 100).padStart(2, "0").replace(/0$/, "");
  return `${whole}${bps % 100 === 0 ? "" : `.${fraction}`}%`;
}
