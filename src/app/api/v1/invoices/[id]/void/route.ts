import { NextResponse } from "next/server";
import { assertUuid } from "@/lib/services/reads";
import { voidCreditNote } from "@/lib/services/p2p/credit-notes";
import { errorToResponse, getActor, readJson } from "@/lib/api/helpers";

/** Void an approved credit note with a reason. FINANCE or ADMIN session only, not the approver. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const actor = await getActor(request);
    const { id } = await params;
    assertUuid(id);
    const body = await readJson<{ reason?: unknown } | null>(request);
    return NextResponse.json(await voidCreditNote(id, { reason: body?.reason as string }, actor.id));
  } catch (error) {
    return errorToResponse(error);
  }
}
