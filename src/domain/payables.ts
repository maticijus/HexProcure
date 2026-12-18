import { Money } from "./money";
import { invoiceTaxSummary, type TaxableLine } from "./invoice-tax";

export interface PayableDoc {
  lines: TaxableLine[];
  currency: string;
  statedTaxMinor: number | null | undefined;
}

export interface PayableGross {
  netMinor: number;
  grossMinor: number;
  taxKnown: boolean;
}

/** What one document bills: net plus the stated tax (the total as printed), else plus the computed tax
 *  when every line has a rate, else net alone and taxKnown false. */
export function payableGross(lines: TaxableLine[], currency: string, statedTaxMinor: number | null | undefined): PayableGross {
  const summary = invoiceTaxSummary(lines, currency, statedTaxMinor);
  if (statedTaxMinor !== null && statedTaxMinor !== undefined) {
    return { netMinor: summary.netMinor, grossMinor: summary.netMinor + statedTaxMinor, taxKnown: true };
  }
  if (summary.grossMinor !== null) return { netMinor: summary.netMinor, grossMinor: summary.grossMinor, taxKnown: true };
  return { netMinor: summary.netMinor, grossMinor: summary.netMinor, taxKnown: false };
}

/** The one rule for what is still owed on an invoice: its payable gross minus that of each APPROVED credit note.
 *  May be 0 or negative. The caller passes approved credit notes only. */
export function openAmount(invoice: PayableDoc, approvedCredits: PayableDoc[]): { openMinor: number; taxKnown: boolean } {
  const own = payableGross(invoice.lines, invoice.currency, invoice.statedTaxMinor);
  let open = Money.of(own.grossMinor, invoice.currency);
  let taxKnown = own.taxKnown;
  for (const credit of approvedCredits) {
    const g = payableGross(credit.lines, credit.currency, credit.statedTaxMinor);
    open = open.subtract(Money.of(g.grossMinor, credit.currency), { allowNegative: true });
    taxKnown = taxKnown && g.taxKnown;
  }
  return { openMinor: open.amount, taxKnown };
}

export const AGING_BUCKETS = ["notDue", "d1_30", "d31_60", "d61_90", "over90", "noDueDate"] as const;
export type AgingBucket = (typeof AGING_BUCKETS)[number];

const DAY_MS = 86_400_000;
const dayNumber = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / DAY_MS;

export function agingBucket(dueDate: string | null, today: string): AgingBucket {
  if (dueDate === null) return "noDueDate";
  const days = dayNumber(today) - dayNumber(dueDate);
  if (days <= 0) return "notDue";
  if (days <= 30) return "d1_30";
  if (days <= 60) return "d31_60";
  if (days <= 90) return "d61_90";
  return "over90";
}

export interface OpenItem {
  currency: string;
  supplierId: string;
  supplierName: string;
  dueDate: string | null;
  openMinor: number;
  taxKnown: boolean;
}

export type BucketSums = Record<AgingBucket, number> & { totalMinor: number; taxUnknown: boolean };
export interface SupplierAging extends BucketSums {
  supplierId: string;
  supplierName: string;
}
export interface CurrencyAging {
  currency: string;
  suppliers: SupplierAging[];
  total: BucketSums;
}

const emptySums = (): BucketSums => ({ notDue: 0, d1_30: 0, d31_60: 0, d61_90: 0, over90: 0, noDueDate: 0, totalMinor: 0, taxUnknown: false });

function addTo(sums: BucketSums, bucket: AgingBucket, item: OpenItem) {
  const next = sums[bucket] + item.openMinor;
  const total = sums.totalMinor + item.openMinor;
  if (!Number.isSafeInteger(next) || !Number.isSafeInteger(total)) throw new Error("Aging sum is out of range");
  sums[bucket] = next;
  sums.totalMinor = total;
  if (!item.taxKnown) sums.taxUnknown = true;
}

/** Six bucket sums per supplier, grouped by currency; never a total across currencies. */
export function ageOpenItems(items: OpenItem[], today: string): CurrencyAging[] {
  const byCurrency = new Map<string, { suppliers: Map<string, SupplierAging>; total: BucketSums }>();
  for (const item of items) {
    const bucket = agingBucket(item.dueDate, today);
    const group = byCurrency.get(item.currency) ?? { suppliers: new Map(), total: emptySums() };
    byCurrency.set(item.currency, group);
    const row = group.suppliers.get(item.supplierId) ?? { supplierId: item.supplierId, supplierName: item.supplierName, ...emptySums() };
    group.suppliers.set(item.supplierId, row);
    addTo(row, bucket, item);
    addTo(group.total, bucket, item);
  }
  return [...byCurrency.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([currency, g]) => ({
      currency,
      suppliers: [...g.suppliers.values()].sort((a, b) => a.supplierName.localeCompare(b.supplierName) || (a.supplierId < b.supplierId ? -1 : 1)),
      total: g.total,
    }));
}
