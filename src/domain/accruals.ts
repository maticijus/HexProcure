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

/** Sums per currency only; two currencies are never added together. */
export function summarizeAccruals(lines: AccrualLine[]): AccrualSummary {
  const rowMap = new Map<string, AccrualRow>();
  for (const line of lines) {
    const amounts = lineAccrual(line);
    const id = `${line.currency.toUpperCase()}\u0000${line.key}`;
    const row = rowMap.get(id) ?? {
      key: line.key,
      currency: line.currency.toUpperCase(),
      receivedNotInvoicedMinor: 0,
      openCommitmentMinor: 0,
    };
    row.receivedNotInvoicedMinor += amounts.receivedNotInvoicedMinor;
    row.openCommitmentMinor += amounts.openCommitmentMinor;
    rowMap.set(id, row);
  }
  const rows = [...rowMap.values()]
    .filter((r) => r.receivedNotInvoicedMinor > 0 || r.openCommitmentMinor > 0)
    .sort(
      (a, b) =>
        a.currency.localeCompare(b.currency) ||
        b.receivedNotInvoicedMinor + b.openCommitmentMinor - (a.receivedNotInvoicedMinor + a.openCommitmentMinor) ||
        a.key.localeCompare(b.key),
    );
  const totalMap = new Map<string, CurrencyAccrual>();
  for (const r of rows) {
    const t = totalMap.get(r.currency) ?? { currency: r.currency, receivedNotInvoicedMinor: 0, openCommitmentMinor: 0 };
    t.receivedNotInvoicedMinor += r.receivedNotInvoicedMinor;
    t.openCommitmentMinor += r.openCommitmentMinor;
    totalMap.set(r.currency, t);
  }
  return { totals: [...totalMap.values()].sort((a, b) => a.currency.localeCompare(b.currency)), rows };
}
