import { NextResponse } from "next/server";
import { errorToResponse, getSessionAdmin, readJson } from "@/lib/api/helpers";
import { DomainError } from "@/lib/services/p2p";
import { createUser, listUsers } from "@/lib/services/users";

export async function GET(request: Request) {
  try {
    await getSessionAdmin(request);
    return NextResponse.json({ users: await listUsers() });
  } catch (error) {
    return errorToResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const actor = await getSessionAdmin(request);
    const body = await readJson<Record<string, unknown>>(request);
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      throw new DomainError("VALIDATION", "Body must be a JSON object");
    }
    return NextResponse.json(await createUser(actor, body), { status: 201 });
  } catch (error) {
    return errorToResponse(error);
  }
}
