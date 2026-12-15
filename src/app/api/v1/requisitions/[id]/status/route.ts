import { NextResponse } from "next/server";
import { statusAccess } from "@/domain/request-status";
import { getRequestStatus } from "@/lib/services/request-status";
import { errorToResponse, getActor } from "@/lib/api/helpers";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const actor = await getActor(request);
    const { id } = await params;
    return NextResponse.json(await getRequestStatus(id, statusAccess(actor.token?.scopes ?? null)));
  } catch (error) {
    return errorToResponse(error);
  }
}
