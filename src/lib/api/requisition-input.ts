import { SUPPORTED_CURRENCIES } from "@/lib/format";
import { isUuid } from "@/lib/ids";
import { DomainError } from "@/lib/services/p2p/shared";
import { assertTotalWithinLimit } from "@/lib/services/p2p/shared";
import { MAX_REFERENCE } from "@/lib/services/reads";
import { assertPickable } from "@/lib/services/master-data/pickable";
import { assertCategoriesPickable } from "@/lib/services/master-data/categories";

export interface RequisitionBody {
  supplierId?: string;
  costCenterId?: string;
  currency?: unknown;
  clientReference?: unknown;
  lines?: { description?: string; quantity?: number; unitPriceMinor?: number; kind?: string; categoryId?: unknown }[];
}

export interface RequisitionInput {
  supplierId: string;
  costCenterId: string;
  currency: string;
  clientReference: string | null;
  lines: { description: string; quantity: number; unitPriceMinor: number; kind: "GOODS" | "SERVICE"; categoryId: string | null }[];
}

/** One validation for create and edit. Returns the normalized input; throws VALIDATION with every shape error joined. */
export async function parseRequisitionInput(body: RequisitionBody): Promise<RequisitionInput> {
  const errors: string[] = [];
  if (!body.supplierId || !isUuid(body.supplierId)) errors.push("supplierId is required");
  if (!body.costCenterId || !isUuid(body.costCenterId)) errors.push("costCenterId is required");
  const currency = body.currency ?? "EUR";
  if (!(SUPPORTED_CURRENCIES as readonly unknown[]).includes(currency))
    errors.push(`currency must be one of ${SUPPORTED_CURRENCIES.join(", ")}`);
  const reference = body.clientReference;
  if (reference !== undefined && (typeof reference !== "string" || !reference.trim() || reference.length > MAX_REFERENCE)) {
    errors.push(`clientReference must be 1 to ${MAX_REFERENCE} characters`);
  }
  const lines = body.lines ?? [];
  if (lines.length === 0) errors.push("at least one line is required");
  for (const [i, line] of lines.entries()) {
    if (!line.description?.trim()) errors.push(`line ${i}: description required`);
    if (!Number.isInteger(line.quantity) || line.quantity! <= 0)
      errors.push(`line ${i}: quantity must be a positive integer`);
    if (!Number.isInteger(line.unitPriceMinor) || line.unitPriceMinor! < 0)
      errors.push(`line ${i}: unitPriceMinor must be a non-negative integer`);
    if (line.categoryId != null && (typeof line.categoryId !== "string" || !isUuid(line.categoryId)))
      errors.push(`line ${i}: categoryId must be a valid id`);
  }
  if (errors.length > 0) throw new DomainError("VALIDATION", errors.join("; "));

  assertTotalWithinLimit(lines.map((l) => ({ quantity: l.quantity!, unitPriceMinor: l.unitPriceMinor! })));
  await assertPickable(body.supplierId!, body.costCenterId!);
  await assertCategoriesPickable(lines.flatMap((l) => (l.categoryId ? [l.categoryId as string] : [])));

  return {
    supplierId: body.supplierId!,
    costCenterId: body.costCenterId!,
    currency: currency as string,
    clientReference: reference === undefined ? null : (reference as string).trim(),
    lines: lines.map((l) => ({
      description: l.description!.trim(),
      quantity: l.quantity!,
      unitPriceMinor: l.unitPriceMinor!,
      kind: l.kind === "SERVICE" ? ("SERVICE" as const) : ("GOODS" as const),
      categoryId: (l.categoryId as string | null | undefined) ?? null,
    })),
  };
}
