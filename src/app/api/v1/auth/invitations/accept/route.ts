import { NextResponse } from "next/server";
import { errorToResponse } from "@/lib/api/helpers";
import { acceptInvitation } from "@/lib/services/auth-tokens-flows";

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => null);
    await acceptInvitation(typeof body === "object" && body !== null ? body : {});
    return NextResponse.json({ ok: true });
  } catch (error) {
    return errorToResponse(error);
  }
}
