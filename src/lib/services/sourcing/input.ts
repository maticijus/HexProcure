import { BodyReader } from "@/lib/api/validate";
import { isUuid } from "@/lib/ids";

export const MAX_LINES = 30;
export const MAX_SUPPLIERS = 20;
const MAX_QUANTITY = 100_000;

export interface RfqLineDraft {
  description: string;
  quantity: number;
  unit: string | null;
}

export interface RfqInput {
  title: string;
  description: string | null;
  currency: string;
  dueDate: string | null;
  costCenterId: string | null;
  categoryId?: string | null;
  lines: RfqLineDraft[];
  supplierIds: string[];
}

export interface QuotePriceInput {
  rfqLineId: string;
  unitPriceMinor: number;
}

export interface QuoteInput {
  validUntil: string | null;
  leadTimeDays: number | null;
  notes: string | null;
  prices: QuotePriceInput[];
}

type Raw = Record<string, unknown>;

const isRecord = (v: unknown): v is Raw => typeof v === "object" && v !== null && !Array.isArray(v);

function isIsoDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  return new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}

const CONTROL = /[\u0000-\u0008\u000a-\u001f\u007f]/;

/** Single-line text: tabs become spaces, any other control character (CR and LF included) is refused. */
function oneLine(value: string): string | null {
  const text = value.replace(/\t/g, " ").trim();
  return CONTROL.test(text) ? null : text;
}

function optionalText(body: Raw, field: string, max: number, errors: string[]): string | null | undefined {
  if (!(field in body)) return undefined;
  const value = body[field];
  if (value === null || value === "") return null;
  if (typeof value !== "string" || value.trim().length > max) {
    errors.push(`${field} must be text of at most ${max} characters`);
    return undefined;
  }
  return value.trim();
}

function optionalDate(body: Raw, field: string, errors: string[]): string | null | undefined {
  if (!(field in body)) return undefined;
  const value = body[field];
  if (value === null || value === "") return null;
  if (!isIsoDate(value)) {
    errors.push(`${field} must look like 2026-01-31`);
    return undefined;
  }
  return value;
}

function readLines(raw: unknown, errors: string[]): RfqLineDraft[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_LINES) {
    errors.push(`lines must hold 1 to ${MAX_LINES} entries`);
    return undefined;
  }
  const lines: RfqLineDraft[] = [];
  raw.forEach((entry, i) => {
    const at = `lines[${i}]`;
    if (!isRecord(entry)) {
      errors.push(`${at} must be an object`);
      return;
    }
    const description = typeof entry.description === "string" ? oneLine(entry.description) ?? "" : "";
    if (!description || description.length > 500) errors.push(`${at}.description is required (at most 500 characters)`);
    const quantity = entry.quantity;
    if (!Number.isSafeInteger(quantity) || (quantity as number) < 1 || (quantity as number) > MAX_QUANTITY) {
      errors.push(`${at}.quantity must be a whole number from 1 to ${MAX_QUANTITY}`);
    }
    const unit = optionalText(entry, "unit", 30, errors);
    if (unit && oneLine(unit) !== unit) errors.push(`${at}.unit must not contain control characters`);
    lines.push({ description, quantity: quantity as number, unit: unit ?? null });
  });
  return lines;
}

function readSupplierIds(raw: unknown, errors: string[]): string[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_SUPPLIERS) {
    errors.push(`supplierIds must hold 1 to ${MAX_SUPPLIERS} entries`);
    return undefined;
  }
  raw.forEach((id, i) => {
    if (typeof id !== "string" || !isUuid(id)) errors.push(`supplierIds[${i}] must be a valid id`);
  });
  return [...new Set(raw as string[])];
}

function readCostCenterId(body: Raw, errors: string[]): string | null | undefined {
  if (!("costCenterId" in body)) return undefined;
  if (body.costCenterId === null) return null;
  if (typeof body.costCenterId !== "string" || !isUuid(body.costCenterId)) {
    errors.push("costCenterId must be a valid id");
    return undefined;
  }
  return body.costCenterId;
}

function readCategoryId(body: Raw, errors: string[]): string | null | undefined {
  if (!("categoryId" in body)) return undefined;
  if (body.categoryId === null) return null;
  if (typeof body.categoryId !== "string" || !isUuid(body.categoryId)) {
    errors.push("categoryId must be a valid id");
    return undefined;
  }
  return body.categoryId;
}

function singleLine(reader: BodyReader, raw: Raw, field: string): string | undefined {
  const value = reader.string(field);
  if (value === undefined) return undefined;
  const clean = oneLine(value);
  if (clean === null) reader.errors.push(`${field} must not contain control characters`);
  return clean ?? undefined;
}

export function parseRfqInput(body: unknown, partial = false): Partial<RfqInput> {
  const reader = new BodyReader(body, partial);
  const raw = body as Raw;
  const errors = reader.errors;
  const skip = (field: string) => partial && !(field in raw);
  const input: Partial<RfqInput> = {
    title: singleLine(reader, raw, "title"),
    currency: partial || "currency" in raw ? reader.currency("currency") : "EUR",
    description: optionalText(raw, "description", 2000, errors),
    dueDate: optionalDate(raw, "dueDate", errors),
    costCenterId: readCostCenterId(raw, errors),
    categoryId: readCategoryId(raw, errors),
    lines: skip("lines") ? undefined : readLines(raw.lines, errors),
    supplierIds: skip("supplierIds") ? undefined : readSupplierIds(raw.supplierIds, errors),
  };
  if (!partial) {
    input.description ??= null;
    input.dueDate ??= null;
    input.costCenterId ??= null;
    input.categoryId ??= null;
  }
  reader.done();
  return Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) as Partial<RfqInput>;
}

function readPrices(raw: unknown, errors: string[]): QuotePriceInput[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_LINES) {
    errors.push(`prices must hold 1 to ${MAX_LINES} entries`);
    return [];
  }
  return raw.flatMap((entry, i) => {
    if (!isRecord(entry)) {
      errors.push(`prices[${i}] must be an object`);
      return [];
    }
    const line = new BodyReader(entry);
    const rfqLineId = line.uuid("rfqLineId");
    const unitPriceMinor = line.nonNegativeInt("unitPriceMinor");
    errors.push(...line.errors.map((e) => `prices[${i}].${e}`));
    return rfqLineId === undefined || unitPriceMinor === undefined ? [] : [{ rfqLineId, unitPriceMinor }];
  });
}

export function parseQuoteInput(body: unknown): QuoteInput & { supplierId: string } {
  const reader = new BodyReader(body);
  const raw = body as Raw;
  const supplierId = reader.uuid("supplierId");
  const leadTimeDays = "leadTimeDays" in raw && raw.leadTimeDays !== null ? reader.nonNegativeInt("leadTimeDays") : null;
  const input = {
    supplierId: supplierId as string,
    validUntil: optionalDate(raw, "validUntil", reader.errors) ?? null,
    leadTimeDays: leadTimeDays ?? null,
    notes: optionalText(raw, "notes", 2000, reader.errors) ?? null,
    prices: readPrices(raw.prices, reader.errors),
  };
  reader.done();
  return input;
}

export function parseAwardInput(body: unknown): { quoteId: string; costCenterId?: string; confirmExpired: boolean } {
  const reader = new BodyReader(body);
  const raw = body as Raw;
  const quoteId = reader.uuid("quoteId") as string;
  const costCenterId = raw.costCenterId === undefined || raw.costCenterId === null ? undefined : reader.uuid("costCenterId");
  if (raw.confirmExpired !== undefined && typeof raw.confirmExpired !== "boolean") reader.errors.push("confirmExpired must be true or false");
  reader.done();
  return { quoteId, costCenterId, confirmExpired: raw.confirmExpired === true };
}
