import { NextResponse } from "next/server";
import { createInvoice } from "@/lib/services/p2p";
import { retryDeadlock } from "@/lib/db/retry";
import { withIdempotency } from "@/lib/api/idempotency";
import { errorToResponse, getActor, readJson } from "@/lib/api/helpers";
import { db } from "@/lib/db";
import { tokenAllows } from "@/domain/scopes";
import { ruleCheckForInvoice } from "@/lib/services/invoice-rules-check";
import { listInvoices, parseListQuery } from "@/lib/services/reads";

interface CreateInvoiceBody {
  kind?: "INVOICE" | "CREDIT_NOTE";
  creditedInvoiceId?: string | null;
  supplierId?: string;
  purchaseOrderId?: string | null;
  currency?: string | null;
  number?: string;
  statedTaxMinor?: number | null;
  issueDate?: string | null;
  dueDate?: string | null;
  paymentTermsDays?: number | null;
  lines?: {
    poLineId?: string;
    description?: string;
    costCenterId?: string;
    quantity?: number;
    unitPriceMinor?: number;
    amountMinor?: number;
    taxRateBps?: number | null;
    taxCategory?: string | null;
  }[];
}

export async function POST(request: Request) {
  try {
    const actor = await getActor(request);
    return await withIdempotency(request, actor, async () => {
      const body = await readJson<CreateInvoiceBody>(request);
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return NextResponse.json({ error: { code: "VALIDATION", message: "the body must be a JSON object" } }, { status: 400 });
      }
      if (body.number != null && typeof body.number !== "string") {
        return NextResponse.json({ error: { code: "VALIDATION", message: "number must be a string" } }, { status: 400 });
      }
      if (!body.supplierId || typeof body.number !== "string" || !body.number.trim()) {
        return NextResponse.json(
          { error: { code: "VALIDATION", message: "supplierId and number are required" } },
          { status: 400 },
        );
      }
      if (!Array.isArray(body.lines) || body.lines.length === 0) {
        return NextResponse.json(
          { error: { code: "VALIDATION", message: "at least one invoice line is required" } },
          { status: 400 },
        );
      }
      const invoice = await retryDeadlock(
        createInvoice,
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
      return NextResponse.json(
        { id: invoice.id, status: invoice.status, number: invoice.number, ruleCheck: !actor.token || tokenAllows(actor.token.scopes, "GET", `/invoices/${invoice.id}`) ? await ruleCheckForInvoice(db, invoice) : null },
        { status: 201 },
      );
    });
  } catch (error) {
    return errorToResponse(error);
  }
}

export async function GET(request: Request) {
  try {
    await getActor(request);
    const query = parseListQuery(request.url, "invoice");
    const items = await listInvoices(query);
    return NextResponse.json({ invoices: items, limit: query.limit, offset: query.offset });
  } catch (error) {
    return errorToResponse(error);
  }
}
