import { NextResponse } from "next/server";
import { rejectInvoice } from "@/lib/services/p2p/invoice-reject";
import { assertUuid } from "@/lib/services/reads";
import { errorToResponse, getActor, readJson } from "@/lib/api/helpers";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const actor = await getActor(request);
    const { id } = await params;
    assertUuid(id);
    const body = await readJson<{ reason?: unknown }>(request);
    return NextResponse.json(await rejectInvoice(id, { reason: body?.reason }, actor.id));
  } catch (error) {
    return errorToResponse(error);
  }
}
