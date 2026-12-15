import { NextResponse } from "next/server";
import { errorToResponse, getActor } from "@/lib/api/helpers";
import { assertUuid } from "@/lib/services/reads";
import { withdrawQuote } from "@/lib/services/sourcing";

export async function POST(request: Request, { params }: { params: Promise<{ id: string; quoteId: string }> }) {
  try {
    const actor = await getActor(request);
    const { id, quoteId } = await params;
    assertUuid(id);
    assertUuid(quoteId);
    return NextResponse.json(await withdrawQuote(id, quoteId, actor.id));
  } catch (error) {
    return errorToResponse(error);
  }
}
