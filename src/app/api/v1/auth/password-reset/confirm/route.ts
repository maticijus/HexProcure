import { NextResponse } from "next/server";
import { errorToResponse } from "@/lib/api/helpers";
import { confirmPasswordReset } from "@/lib/services/auth-tokens-flows";

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => null);
    await confirmPasswordReset(typeof body === "object" && body !== null ? body : {});
    return NextResponse.json({ ok: true });
  } catch (error) {
    return errorToResponse(error);
  }
}
