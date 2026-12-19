import { NextResponse } from "next/server";
import { matchInvoiceById } from "@/lib/services/p2p";
import { db } from "@/lib/db";
import { eq } from "drizzle-orm";
import { invoices } from "@/lib/db/schema";
import { ruleCheckForInvoice } from "@/lib/services/invoice-rules-check";
import { errorToResponse, getActor } from "@/lib/api/helpers";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const actor = await getActor(request);
    const { id } = await params;
    const result = await matchInvoiceById(id, actor.id);
    const [invoice] = await db.select().from(invoices).where(eq(invoices.id, id));
    return NextResponse.json({ ...result, ruleCheck: invoice ? await ruleCheckForInvoice(db, invoice) : null });
  } catch (error) {
    return errorToResponse(error);
  }
}
