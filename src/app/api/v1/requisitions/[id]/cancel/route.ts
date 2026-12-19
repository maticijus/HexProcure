import { NextResponse } from "next/server";
import { errorToResponse, getActor } from "@/lib/api/helpers";
import { cancelRequisition } from "@/lib/services/p2p/requisition-lifecycle";
import { assertUuid } from "@/lib/services/reads";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const actor = await getActor(request);
    const { id } = await params;
    assertUuid(id);
    return NextResponse.json(await cancelRequisition(id, actor.id));
  } catch (error) {
    return errorToResponse(error);
  }
}
