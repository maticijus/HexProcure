import { NextResponse } from "next/server";
import { errorToResponse, readSessionCookie } from "@/lib/api/helpers";
import { revokeSession } from "@/lib/services/sessions";
import { withSecure } from "@/lib/cookie-secure";

export async function POST(request: Request) {
  try {
    const token = readSessionCookie(request);
    if (token) await revokeSession(token);
    const res = NextResponse.json({ ok: true });
    res.headers.set("set-cookie", withSecure("hexprocure_session=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0", request));
    return res;
  } catch (error) {
    return errorToResponse(error);
  }
}
