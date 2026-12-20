import { NextResponse } from "next/server";
import { matchInvoiceById } from "@/lib/services/p2p";
import { db } from "@/lib/db";
import { tokenAllows } from "@/domain/scopes";
import { ruleCheckForInvoiceId } from "@/lib/services/invoice-rules-check";
import { errorToResponse, getActor } from "@/lib/api/helpers";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const actor = await getActor(request);
    const { id } = await params;
    const result = await matchInvoiceById(id, actor.id);
    // rule data only for a caller who may read the invoice (same scope check as GET /invoices/:id)
    const mayRead = !actor.token || tokenAllows(actor.token.scopes, "GET", `/invoices/${id}`);
    return NextResponse.json({ ...result, ruleCheck: mayRead ? await ruleCheckForInvoiceId(db, id) : null });
  } catch (error) {
    return errorToResponse(error);
  }
}
