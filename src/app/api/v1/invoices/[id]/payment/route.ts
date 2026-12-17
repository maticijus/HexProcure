import { NextResponse } from "next/server";
import { assertUuid } from "@/lib/services/reads";
import { recordInvoicePayment, revertInvoicePayment } from "@/lib/services/p2p";
import { errorToResponse, getActor, readJson } from "@/lib/api/helpers";

/** Mark an approved invoice paid on the given ISO date. FINANCE or ADMIN session only. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const actor = await getActor(request);
    const { id } = await params;
    assertUuid(id);
    const body = await readJson<{ paidOn?: unknown } | null>(request);
    return NextResponse.json(await recordInvoicePayment(id, body?.paidOn as string, actor.id));
  } catch (error) {
    return errorToResponse(error);
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const actor = await getActor(request);
    const { id } = await params;
    assertUuid(id);
    return NextResponse.json(await revertInvoicePayment(id, actor.id));
  } catch (error) {
    return errorToResponse(error);
  }
}
