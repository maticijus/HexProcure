import type { ProposedInvoiceLine } from "@/domain/invoice-lines";
import { parsePercentToBps } from "@/domain/invoice-tax";
import { parseMajorAmount } from "@/domain/money";
import { t } from "@/lib/i18n";

export interface PoLineOption {
  id: string;
  description: string;
  kind: "GOODS" | "SERVICE";
  quantityOrdered: number;
  unitPriceMinor: number;
}

export interface DraftLine {
  poLineId: string;
  description: string;
  kind: "GOODS" | "SERVICE";
  quantity: string;
  unitPrice: string;
  /** Tax rate as typed, in percent ("19", "7.5"). Blank or missing: unknown. */
  taxRate?: string;
}

export interface InvoicePayloadLine {
  poLineId: string;
  quantity: number;
  unitPriceMinor: number;
  amountMinor?: number;
  taxRateBps?: number;
}

function fractionDigits(currency: string): number {
  return new Intl.NumberFormat("en-US", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
}

function toMajor(minor: number, currency: string): string {
  const digits = fractionDigits(currency);
  return (minor / 10 ** digits).toFixed(digits);
}

function toMinor(major: string, currency: string): number {
  return Math.round(parseFloat(major) * 10 ** fractionDigits(currency));
}

export function prefillLines(poLines: PoLineOption[], currency: string): DraftLine[] {
  return poLines.map((l) =>
    l.kind === "SERVICE"
      ? { poLineId: l.id, description: l.description, kind: l.kind, quantity: "1", unitPrice: toMajor(l.quantityOrdered * l.unitPriceMinor, currency) }
      : { poLineId: l.id, description: l.description, kind: l.kind, quantity: String(l.quantityOrdered), unitPrice: toMajor(l.unitPriceMinor, currency) },
  );
}

function matchedIds(proposed: ProposedInvoiceLine[]): Set<string> {
  return new Set(proposed.flatMap((p) => (p.poLineId ? [p.poLineId] : [])));
}

export function applyExtracted(lines: DraftLine[], proposed: ProposedInvoiceLine[], currency: string): DraftLine[] {
  const byPoLine = new Map(proposed.filter((p) => p.poLineId).map((p) => [p.poLineId, p]));
  return lines.map((line) => {
    const hit = byPoLine.get(line.poLineId);
    if (!hit) return { ...line, quantity: "0" };
    return line.kind === "SERVICE"
      ? { ...line, quantity: "1", unitPrice: toMajor(hit.amountMinor, currency) }
      : { ...line, quantity: String(hit.quantity), unitPrice: toMajor(hit.unitPriceMinor, currency) };
  });
}

export function unmatchedNote(lines: DraftLine[], proposed: ProposedInvoiceLine[]): string | null {
  const matched = matchedIds(proposed);
  const count = lines.filter((l) => !matched.has(l.poLineId)).length;
  return count === 0 ? null : t(count === 1 ? "invoices.lines_not_found_one" : "invoices.lines_not_found_other", { count });
}

const invoiced = (l: Pick<DraftLine, "quantity">) => Number(l.quantity) > 0;
const typedRate = (l: Pick<DraftLine, "taxRate">) => (l.taxRate ?? "").trim();

export function toInvoicePayload(lines: DraftLine[], currency: string): InvoicePayloadLine[] {
  return lines.filter(invoiced).map((l) => {
    const unitPriceMinor = toMinor(l.unitPrice, currency);
    const quantity = Number(l.quantity);
    const rate = parsePercentToBps(typedRate(l));
    return {
      poLineId: l.poLineId,
      quantity,
      unitPriceMinor,
      ...(l.kind === "SERVICE" ? { amountMinor: unitPriceMinor } : {}),
      ...(rate.ok ? { taxRateBps: rate.bps } : {}),
    };
  });
}

/** The stated tax total as typed to minor units; blank is unknown (null). Call taxInputProblem first. */
export function statedTaxToMinor(input: string, currency: string): number | null {
  if (input.trim() === "") return null;
  const parsed = parseMajorAmount(input, currency, { allowZero: true });
  return parsed.ok ? parsed.minor : null;
}

/** First problem in the typed tax fields, as text for the user, or null. */
export function taxInputProblem(lines: Pick<DraftLine, "quantity" | "taxRate">[], statedTax: string, currency: string): string | null {
  const badRate = lines.some((l) => invoiced(l) && typedRate(l) !== "" && !parsePercentToBps(typedRate(l)).ok);
  if (badRate) return t("invoices.tax_rate_problem");
  if (statedTax.trim() !== "" && !parseMajorAmount(statedTax, currency, { allowZero: true }).ok) {
    return t("invoices.stated_tax_problem");
  }
  return null;
}

export interface NoOrderDraftLine {
  description: string;
  quantity: string;
  unitPrice: string;
  taxRate: string;
  costCenterId: string;
}

/** Request lines of an invoice without a purchase order, or null when an entry cannot be read. */
export function toNoOrderPayload(lines: NoOrderDraftLine[], currency: string) {
  if (!/^[A-Za-z]{3}$/.test(currency)) return null;
  const payload = [];
  for (const l of lines) {
    const price = parseMajorAmount(l.unitPrice, currency, { allowZero: true });
    if (!price.ok || !/^[1-9]\d*$/.test(l.quantity.trim())) return null;
    const rate = parsePercentToBps(typedRate(l));
    payload.push({
      description: l.description.trim(),
      quantity: Number(l.quantity),
      unitPriceMinor: price.minor,
      ...(rate.ok ? { taxRateBps: rate.bps } : {}),
      costCenterId: l.costCenterId,
    });
  }
  return payload;
}
