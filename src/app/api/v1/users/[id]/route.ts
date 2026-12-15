import { NextResponse } from "next/server";
import { errorToResponse, getSessionAdmin, readJson } from "@/lib/api/helpers";
import { isUuid } from "@/lib/ids";
import { DomainError } from "@/lib/services/p2p";
import { updateUser } from "@/lib/services/users";

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const actor = await getSessionAdmin(request);
    const { id } = await params;
    if (!isUuid(id)) throw new DomainError("VALIDATION", "Invalid user id");
    const body = await readJson<Record<string, unknown>>(request);
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      throw new DomainError("VALIDATION", "Body must be a JSON object");
    }
    const { name, role, active } = body;
    return NextResponse.json(await updateUser(actor, id, { name, role, active }));
  } catch (error) {
    return errorToResponse(error);
  }
}
