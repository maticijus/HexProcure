import type { EInvoiceLine } from "@/domain/einvoice";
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
  /** The tax category code of an imported file, carried to the create body; the user does not edit it. */
  taxCategory?: string | null;
}

export interface InvoicePayloadLine {
  poLineId: string;
  quantity: number;
  unitPriceMinor: number;
  amountMinor?: number;
  taxRateBps?: number;
  taxCategory?: string;
}

function fractionDigits(currency: string): number {
  return new Intl.NumberFormat("en-US", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
}

export function toMajor(minor: number, currency: string): string {
  const digits = fractionDigits(currency);
  return (minor / 10 ** digits).toFixed(digits);
}

export function prefillLines(poLines: PoLineOption[], currency: string): DraftLine[] {
  return poLines.map((l) =>
    l.kind === "SERVICE"
      ? { poLineId: l.id, description: l.description, kind: l.kind, quantity: "1", unitPrice: toMajor(l.quantityOrdered * l.unitPriceMinor, currency) }
      : { poLineId: l.id, description: l.description, kind: l.kind, quantity: String(l.quantityOrdered), unitPrice: toMajor(l.unitPriceMinor, currency) },
  );
}

/** A line no file or extracted line matches: goods drop out at 0, a service stays at 1 with amount 0. */
function unmatchedLine<T extends Pick<DraftLine, "kind" | "quantity" | "unitPrice">>(line: T, currency: string): T {
  return line.kind === "SERVICE" ? { ...line, quantity: "1", unitPrice: toMajor(0, currency) } : { ...line, quantity: "0" };
}

function matchedIds(proposed: ProposedInvoiceLine[]): Set<string> {
  return new Set(proposed.flatMap((p) => (p.poLineId ? [p.poLineId] : [])));
}

export function applyExtracted(lines: DraftLine[], proposed: ProposedInvoiceLine[], currency: string): DraftLine[] {
  const byPoLine = new Map(proposed.filter((p) => p.poLineId).map((p) => [p.poLineId, p]));
  return lines.map((line) => {
    const hit = byPoLine.get(line.poLineId);
    if (!hit) return unmatchedLine(line, currency);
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

/** A line is billed when its quantity is above 0; a service line also needs an amount that is not blank or exactly 0. */
const invoiced = (l: { quantity: string; kind?: string; unitPrice?: string }) =>
  Number(l.quantity) > 0 && !(l.kind === "SERVICE" && l.unitPrice !== undefined && Number(l.unitPrice) === 0);
const typedRate = (l: Pick<DraftLine, "taxRate">) => (l.taxRate ?? "").trim();

/** Request lines of an invoice on an order, or null when a typed amount cannot be read. */
export function toInvoicePayload(lines: DraftLine[], currency: string): InvoicePayloadLine[] | null {
  const payload = [];
  for (const l of lines.filter(invoiced)) {
    const price = parseMajorAmount(l.unitPrice, currency, { allowZero: true });
    if (!price.ok) return null;
    const rate = parsePercentToBps(typedRate(l));
    payload.push({
      poLineId: l.poLineId,
      quantity: Number(l.quantity),
      unitPriceMinor: price.minor,
      ...(l.kind === "SERVICE" ? { amountMinor: price.minor } : {}),
      ...(rate.ok ? { taxRateBps: rate.bps } : {}),
      ...(l.taxCategory ? { taxCategory: l.taxCategory } : {}),
    });
  }
  return payload;
}

/** The stated tax total as typed to minor units; blank is unknown (null). Call taxInputProblem first. */
export function statedTaxToMinor(input: string, currency: string): number | null {
  if (input.trim() === "") return null;
  const parsed = parseMajorAmount(input, currency, { allowZero: true });
  return parsed.ok ? parsed.minor : null;
}

/** First problem in the typed tax fields, as text for the user, or null. */
export function taxInputProblem(lines: (Pick<DraftLine, "quantity" | "taxRate"> & { kind?: string; unitPrice?: string })[], statedTax: string, currency: string): string | null {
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
  /** As in DraftLine: from an imported file, not typed. */
  taxCategory?: string | null;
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
      ...(l.taxCategory ? { taxCategory: l.taxCategory } : {}),
      costCenterId: l.costCenterId,
    });
  }
  return payload;
}

export interface CreditDraftLine extends Omit<NoOrderDraftLine, "costCenterId"> {
  /** null on an invoice without a purchase order. */
  poLineId: string | null;
  costCenterId: string | null;
  costCenter: string | null;
  kind: "GOODS" | "SERVICE";
}

export interface CreditedLine {
  poLineId: string | null;
  costCenterId: string | null;
  costCenter: string | null;
  description: string | null;
  kind: string | null;
  quantity: number;
  unitPriceMinor: number;
  lineTotalMinor: number;
  taxRateBps: number | null;
}

/** A credit note starts as everything the invoice billed; the user lowers it. */
export function prefillCreditLines(lines: CreditedLine[], currency: string): CreditDraftLine[] {
  return lines.map((l) => {
    const service = l.kind === "SERVICE";
    return {
      poLineId: l.poLineId,
      costCenterId: l.costCenterId,
      costCenter: l.costCenter,
      description: l.description ?? "",
      kind: service ? "SERVICE" : "GOODS",
      quantity: service ? "1" : String(l.quantity),
      unitPrice: toMajor(service ? l.lineTotalMinor : l.unitPriceMinor, currency),
      taxRate: l.taxRateBps === null ? "" : String(l.taxRateBps / 100),
    };
  });
}

/** Request lines of a credit note, or null when nothing is credited or an entry cannot be read.
 *  A quantity of 0, or a service amount of 0, leaves the line out. */
export function toCreditPayload(lines: CreditDraftLine[], currency: string) {
  const credited = lines.filter(invoiced);
  if (credited.length === 0) return null;
  if (credited.every((l) => l.poLineId !== null)) {
    return toInvoicePayload(credited.map((l) => ({ ...l, poLineId: l.poLineId! })), currency);
  }
  return toNoOrderPayload(credited.map((l) => ({ ...l, costCenterId: l.costCenterId! })), currency);
}

/** A line of the import answer. A hand-built initial line (a resubmit) may leave the category out,
 *  and only a resubmit sets poLineId: a line of an imported file has none. */
export type ImportedLine = Omit<EInvoiceLine, "taxCategory"> & { taxCategory?: string | null; poLineId?: string };

const percent = (bps: number | null) => (bps === null ? "" : String(bps / 100));
const matchKey = (text: string) => text.trim().toLowerCase();

export function importedNoOrderLines(draftLines: ImportedLine[], currency: string): NoOrderDraftLine[] {
  return draftLines.map((l) => ({
    description: l.description,
    quantity: String(l.quantity),
    unitPrice: toMajor(l.unitPriceMinor, currency),
    taxRate: percent(l.taxRateBps),
    costCenterId: "",
    ...(l.taxCategory ? { taxCategory: l.taxCategory } : {}),
  }));
}

/** The order line id first (resubmit only), then, for file lines, the exact description over all
 *  lines and the item name; each line is used once. */
function matchFileLines(lines: { description: string; poLineId: string | null }[], draftLines: ImportedLine[]) {
  const unused = new Set(draftLines);
  const hits = new Map<number, ImportedLine>();
  lines.forEach((line, i) => {
    const hit = [...unused].find((f) => f.poLineId !== undefined && f.poLineId === line.poLineId);
    if (!hit) return;
    hits.set(i, hit);
    unused.delete(hit);
  });
  for (const field of ["description", "name"] as const) {
    lines.forEach((line, i) => {
      if (hits.has(i) || !matchKey(line.description)) return;
      const hit = [...unused].find((f) => f.poLineId === undefined && matchKey(f[field] ?? "") === matchKey(line.description));
      if (!hit) return;
      hits.set(i, hit);
      unused.delete(hit);
    });
  }
  return { hits, unmatched: unused.size };
}

export function applyImportedLines(lines: DraftLine[], draftLines: ImportedLine[], currency: string) {
  const { hits, unmatched } = matchFileLines(lines, draftLines);
  const applied = lines.map((line, i): DraftLine => {
    const hit = hits.get(i);
    if (!hit) return unmatchedLine(line, currency);
    const taxRate = percent(hit.taxRateBps);
    const taxCategory = hit.taxCategory ? { taxCategory: hit.taxCategory } : {};
    return line.kind === "SERVICE"
      ? { ...line, quantity: "1", unitPrice: toMajor(hit.netMinor, currency), taxRate, ...taxCategory }
      : { ...line, quantity: String(hit.quantity), unitPrice: toMajor(hit.unitPriceMinor, currency), taxRate, ...taxCategory };
  });
  return { lines: applied, unmatched };
}

/** As applyImportedLines, except that goods keep the billed unit price. */
export function applyImportedCreditLines(lines: CreditDraftLine[], draftLines: ImportedLine[], currency: string) {
  const { hits, unmatched } = matchFileLines(lines, draftLines);
  let priceDiffers = 0;
  const applied = lines.map((line, i): CreditDraftLine => {
    const hit = hits.get(i);
    if (!hit) return unmatchedLine(line, currency);
    const taxRate = percent(hit.taxRateBps);
    if (line.kind === "SERVICE") return { ...line, quantity: "1", unitPrice: toMajor(hit.netMinor, currency), taxRate };
    if (toMajor(hit.unitPriceMinor, currency) !== line.unitPrice) priceDiffers += 1;
    return { ...line, quantity: String(hit.quantity), taxRate };
  });
  return { lines: applied, unmatched, priceDiffers };
}

interface StoredLine {
  poLineId: string | null;
  description: string | null;
  costCenterId: string | null;
  quantity: number;
  unitPriceMinor: number;
  lineTotalMinor: number;
  taxRateBps: number | null;
  taxCategory: string | null;
}

/** The lines a resubmit form on an order starts with: the stored values and the stored category. */
export function resubmitOrderLines(stored: StoredLine[], orderLines: { id: string; description: string }[]): ImportedLine[] {
  return stored.flatMap((l) => {
    const described = orderLines.find((p) => p.id === l.poLineId)?.description;
    return described === undefined
      ? []
      : [{ poLineId: l.poLineId ?? undefined, description: described, quantity: l.quantity, unitPriceMinor: l.unitPriceMinor, netMinor: l.lineTotalMinor, taxRateBps: l.taxRateBps, taxCategory: l.taxCategory }];
  });
}

/** The lines a resubmit form without an order starts with. */
export function resubmitNoOrderLines(stored: StoredLine[], currency: string): NoOrderDraftLine[] {
  return stored.map((l) => ({
    description: l.description ?? "",
    quantity: String(l.quantity),
    unitPrice: toMajor(l.unitPriceMinor, currency),
    taxRate: percent(l.taxRateBps),
    costCenterId: l.costCenterId ?? "",
    ...(l.taxCategory ? { taxCategory: l.taxCategory } : {}),
  }));
}
