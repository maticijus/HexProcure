import { Money } from "./money";
import type { PoLineKind } from "./matching";

export interface AccrualLine {
  /** Group label: supplier or cost center name. */
  key: string;
  currency: string;
  poStatus: "OPEN" | "CLOSED" | "CANCELLED";
  kind: PoLineKind;
  quantityOrdered: number;
  unitPriceMinor: number;
  receivedQty: number;
  invoicedQty: number;
  /** Billed amount on committed invoices; the authoritative figure for SERVICE lines. */
  invoicedAmountMinor: number;
  /** SERVICE lines only: any receipt accepts the whole line, as matching does. */
  accepted: boolean;
}

export interface AccrualAmounts {
  receivedNotInvoicedMinor: number;
  openCommitmentMinor: number;
}

export interface AccrualRow extends AccrualAmounts {
  key: string;
  currency: string;
}

export interface CurrencyAccrual extends AccrualAmounts {
  currency: string;
}

export interface AccrualSummary {
  totals: CurrencyAccrual[];
  rows: AccrualRow[];
}

function positive(from: Money, minus: Money): Money {
  return from.isLessThanOrEqual(minus) ? Money.of(0, from.currency) : from.subtract(minus);
}

function lineAccrual(line: AccrualLine): AccrualAmounts {
  const zero = Money.of(0, line.currency);
  if (line.poStatus === "CANCELLED") return { receivedNotInvoicedMinor: 0, openCommitmentMinor: 0 };
  const unit = Money.of(line.unitPriceMinor, line.currency);
  const ordered = unit.multiply(line.quantityOrdered);
  let received: Money;
  let invoiced: Money;
  if (line.kind === "SERVICE") {
    received = line.accepted ? ordered : zero;
    invoiced = Money.of(line.invoicedAmountMinor, line.currency);
  } else {
    received = unit.multiply(line.receivedQty);
    invoiced = unit.multiply(line.invoicedQty);
  }
  return {
    receivedNotInvoicedMinor: positive(received, invoiced).amount,
    openCommitmentMinor: line.poStatus === "OPEN" ? positive(ordered, received).amount : 0,
  };
}

interface Sum {
  receivedNotInvoiced: Money;
  openCommitment: Money;
}

const emptySum = (currency: string): Sum => ({
  receivedNotInvoiced: Money.of(0, currency),
  openCommitment: Money.of(0, currency),
});

const addTo = (sum: Sum, amounts: AccrualAmounts): Sum => ({
  receivedNotInvoiced: sum.receivedNotInvoiced.add(Money.of(amounts.receivedNotInvoicedMinor, sum.receivedNotInvoiced.currency)),
  openCommitment: sum.openCommitment.add(Money.of(amounts.openCommitmentMinor, sum.openCommitment.currency)),
});

const toAmounts = (sum: Sum): AccrualAmounts => ({
  receivedNotInvoicedMinor: sum.receivedNotInvoiced.amount,
  openCommitmentMinor: sum.openCommitment.amount,
});

/** Sums per currency only; two currencies are never added together. */
export function summarizeAccruals(lines: AccrualLine[]): AccrualSummary {
  const rowSums = new Map<string, { key: string; currency: string; sum: Sum }>();
  for (const line of lines) {
    const currency = line.currency.toUpperCase();
    const id = `${currency}\u0000${line.key}`;
    const row = rowSums.get(id) ?? { key: line.key, currency, sum: emptySum(currency) };
    row.sum = addTo(row.sum, lineAccrual(line));
    rowSums.set(id, row);
  }
  const rows: AccrualRow[] = [...rowSums.values()]
    .map((r) => ({ key: r.key, currency: r.currency, ...toAmounts(r.sum) }))
    .filter((r) => r.receivedNotInvoicedMinor > 0 || r.openCommitmentMinor > 0)
    .sort(
      (a, b) =>
        a.currency.localeCompare(b.currency) ||
        b.receivedNotInvoicedMinor + b.openCommitmentMinor - (a.receivedNotInvoicedMinor + a.openCommitmentMinor) ||
        a.key.localeCompare(b.key),
    );
  const totalSums = new Map<string, Sum>();
  for (const r of rows) totalSums.set(r.currency, addTo(totalSums.get(r.currency) ?? emptySum(r.currency), r));
  const totals = [...totalSums].map(([currency, sum]) => ({ currency, ...toAmounts(sum) }));
  return { totals: totals.sort((a, b) => a.currency.localeCompare(b.currency)), rows };
}
