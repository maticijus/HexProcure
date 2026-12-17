import { NextResponse } from "next/server";
import { errorToResponse, getSessionAdmin } from "@/lib/api/helpers";
import { isUuid } from "@/lib/ids";
import { DomainError } from "@/lib/services/p2p";
import { sendInvitation } from "@/lib/services/auth-tokens-flows";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const actor = await getSessionAdmin(request);
    const { id } = await params;
    if (!isUuid(id)) throw new DomainError("VALIDATION", "Invalid user id");
    await sendInvitation(actor, id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return errorToResponse(error);
  }
}
