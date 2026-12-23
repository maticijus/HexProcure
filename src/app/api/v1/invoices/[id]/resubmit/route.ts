import { NextResponse } from "next/server";
import { resubmitInvoice } from "@/lib/services/p2p/invoice-resubmit";
import type { CreateInvoiceInput } from "@/lib/services/p2p/invoice-core";
import { ruleCheckForInvoice } from "@/lib/services/invoice-rules-check";
import { assertUuid } from "@/lib/services/reads";
import { db } from "@/lib/db";
import { DomainError } from "@/lib/services/p2p/shared";
import { errorToResponse, getActor, readJson } from "@/lib/api/helpers";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const actor = await getActor(request);
    const { id } = await params;
    assertUuid(id);
    const body = await readJson<Partial<CreateInvoiceInput> | null>(request);
    if (body?.number != null && typeof body.number !== "string") {
      throw new DomainError("VALIDATION", "number must be a string");
    }
    if (!body || typeof body !== "object" || !body.supplierId || typeof body.number !== "string" || !body.number.trim() || !Array.isArray(body.lines) || body.lines.length === 0) {
      throw new DomainError("VALIDATION", "supplierId, number and at least one invoice line are required");
    }
    const invoice = await resubmitInvoice(
      id,
      {
        kind: body.kind,
        creditedInvoiceId: body.creditedInvoiceId,
        supplierId: body.supplierId,
        purchaseOrderId: body.purchaseOrderId,
        currency: body.currency,
        number: body.number,
        statedTaxMinor: body.statedTaxMinor,
        issueDate: body.issueDate,
        dueDate: body.dueDate,
        paymentTermsDays: body.paymentTermsDays,
        lines: body.lines.map((l) => ({
          poLineId: l?.poLineId,
          description: l?.description,
          costCenterId: l?.costCenterId,
          quantity: l?.quantity,
          unitPriceMinor: l?.unitPriceMinor,
          amountMinor: l?.amountMinor,
          taxRateBps: l?.taxRateBps,
          taxCategory: l?.taxCategory,
        })),
      },
      actor.id,
    );
    return NextResponse.json({ id: invoice.id, status: invoice.status, number: invoice.number, ruleCheck: await ruleCheckForInvoice(db, invoice) });
  } catch (error) {
    return errorToResponse(error);
  }
}
