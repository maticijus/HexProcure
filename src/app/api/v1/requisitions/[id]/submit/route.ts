import { NextResponse } from "next/server";
import { submitRequisition } from "@/lib/services/p2p";
import { errorToResponse, getActor } from "@/lib/api/helpers";
import { withIdempotency } from "@/lib/api/idempotency";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const actor = await getActor(request);
    const { id } = await params;
    return await withIdempotency(request, actor, async () =>
      NextResponse.json(await submitRequisition(id, actor.id, actor.token)),
    );
  } catch (error) {
    return errorToResponse(error);
  }
}
