import { Money } from "./money";

export type RfqStatus = "DRAFT" | "SENT" | "CLOSED" | "AWARDED" | "CANCELLED";
export type QuoteStatus = "RECEIVED" | "WITHDRAWN";

const TRANSITIONS: Record<RfqStatus, readonly RfqStatus[]> = {
  DRAFT: ["SENT", "CANCELLED"],
  SENT: ["CLOSED", "AWARDED", "CANCELLED"],
  CLOSED: ["AWARDED", "CANCELLED"],
  AWARDED: [],
  CANCELLED: [],
};

export const canTransition = (from: RfqStatus, to: RfqStatus): boolean => TRANSITIONS[from].includes(to);
export const canEditLines = (status: RfqStatus): boolean => status === "DRAFT";
export const canReceiveQuotes = (status: RfqStatus): boolean => status === "SENT";

export interface RfqLineInput {
  id: string;
  quantity: number;
}

/** Unit price in minor units per rfq line id. */
export type QuotePrices = Record<string, number>;

export function missingLineIds(lines: readonly RfqLineInput[], prices: QuotePrices): string[] {
  return lines.filter((l) => prices[l.id] === undefined).map((l) => l.id);
}

/** Null while the quote leaves a line unpriced: a partial sum would look like a bargain. */
export function quoteTotalMinor(lines: readonly RfqLineInput[], prices: QuotePrices, currency: string): number | null {
  if (missingLineIds(lines, prices).length > 0) return null;
  return lines
    .reduce((sum, l) => sum.add(Money.of(prices[l.id], currency).multiply(l.quantity)), Money.of(0, currency))
    .amount;
}

export interface ComparisonQuote {
  id: string;
  supplierId: string;
  status: QuoteStatus;
  /** ISO date, YYYY-MM-DD. */
  validUntil: string | null;
  prices: QuotePrices;
}

export interface ComparisonColumn {
  quoteId: string;
  supplierId: string;
  status: QuoteStatus;
  complete: boolean;
  expired: boolean;
  totalMinor: number | null;
  prices: Record<string, number | null>;
  lowestTotal: boolean;
  lowestLines: string[];
}

const isExpired = (validUntil: string | null, today: string) => validUntil !== null && validUntil < today;

/** Only a received, complete, unexpired quote can be best. Incomplete, withdrawn
 *  and expired quotes stay in the table but are never highlighted. */
export function compareQuotes(
  lines: readonly RfqLineInput[],
  quotes: readonly ComparisonQuote[],
  currency: string,
  today: string,
): ComparisonColumn[] {
  const columns = quotes.map((q): ComparisonColumn => {
    const totalMinor = quoteTotalMinor(lines, q.prices, currency);
    return {
      quoteId: q.id,
      supplierId: q.supplierId,
      status: q.status,
      complete: totalMinor !== null,
      expired: isExpired(q.validUntil, today),
      totalMinor,
      prices: Object.fromEntries(lines.map((l) => [l.id, q.prices[l.id] ?? null])),
      lowestTotal: false,
      lowestLines: [],
    };
  });
  const eligible = columns.filter((c) => c.status === "RECEIVED" && c.complete && !c.expired);
  const best = Math.min(...eligible.map((c) => c.totalMinor!));
  for (const c of eligible) c.lowestTotal = c.totalMinor === best;
  for (const line of lines) {
    const lowest = Math.min(...eligible.map((c) => c.prices[line.id]!));
    for (const c of eligible) if (c.prices[line.id] === lowest) c.lowestLines.push(line.id);
  }
  return columns;
}

/** RFQs one token may send (real e-mail to suppliers) in any rolling 24 hours. */
export const RFQ_SENDS_PER_DAY = 10;

/** Largest value of a Postgres integer column; totals are stored in one. */
export const MAX_TOTAL_MINOR = 2_147_483_647;

export function totalWithinLimit(lines: readonly { quantity: number; unitPriceMinor: number }[]): boolean {
  return lines.reduce((sum, l) => sum + l.quantity * l.unitPriceMinor, 0) <= MAX_TOTAL_MINOR;
}

/** An agent may re-record only a quote that same token entered (`enteredByAgent`), never to make it look newer: not
 *  when the stored quote has expired or was withdrawn, and not by moving its validity later
 *  or clearing it. A person may replace anything. */
export function replaceBlocker(
  existing: { validUntil: string | null; status: QuoteStatus; enteredByAgent: boolean } | undefined,
  next: { validUntil: string | null },
  opts: { today: string; byToken: boolean },
): string | null {
  if (!existing || !opts.byToken) return null;
  if (existing.status === "WITHDRAWN") return "This quote was withdrawn; a person must re-enter it";
  if (!existing.enteredByAgent) return "A person entered this quote; a person must change it";
  if (isExpired(existing.validUntil, opts.today)) {
    return `The stored quote expired on ${existing.validUntil}; a person must re-enter it`;
  }
  const widened = existing.validUntil !== null && (next.validUntil === null || next.validUntil > existing.validUntil);
  return widened ? "An agent cannot extend or clear a quote's validity; a person must change it" : null;
}

export function awardBlocker(
  rfqStatus: RfqStatus,
  quote: { status: QuoteStatus; complete: boolean; validUntil?: string | null } | undefined,
  opts: { today?: string; confirmExpired?: boolean } = {},
): string | null {
  if (rfqStatus !== "SENT" && rfqStatus !== "CLOSED") return `Cannot award an RFQ in status ${rfqStatus}`;
  if (!quote) return "Quote not found on this RFQ";
  if (quote.status === "WITHDRAWN") return "Quote was withdrawn";
  if (!quote.complete) return "Quote must price every line";
  if (opts.today && !opts.confirmExpired && isExpired(quote.validUntil ?? null, opts.today)) {
    return `Quote expired on ${quote.validUntil}; confirm to award it anyway`;
  }
  return null;
}
