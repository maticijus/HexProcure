import { NextResponse } from "next/server";
import { approveInvoice } from "@/lib/services/p2p";
import { retryDeadlock } from "@/lib/db/retry";
import { assertUuid } from "@/lib/services/reads";
import { errorToResponse, getActor } from "@/lib/api/helpers";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const actor = await getActor(request);
    const { id } = await params;
    assertUuid(id);
    return NextResponse.json(await retryDeadlock(() => approveInvoice(id, actor.id)));
  } catch (error) {
    return errorToResponse(error);
  }
}
