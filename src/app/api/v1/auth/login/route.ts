import { NextResponse } from "next/server";
import { login } from "@/lib/services/auth";
import { sessionSetCookieHeader } from "@/lib/auth";
import { limitsPerMinute } from "@/lib/api/request-guards";
import { clearLoginFailuresShared, loginRateLimit, recordLoginFailureShared } from "@/lib/api/rate-limit";
import { DomainError } from "@/lib/services/p2p";
import { errorToResponse, readJson } from "@/lib/api/helpers";
import { withSecure } from "@/lib/cookie-secure";

const LOGIN_WINDOW_MS = 60_000;

/** Only rejected credentials count toward the per-email limit; success resets it. */
async function loginCountingFailures(
  request: Request,
  email: string | null,
  password: string | undefined,
  userAgent: string | null,
): Promise<string> {
  try {
    const token = await login(email ?? undefined, password, userAgent);
    if (email) await clearLoginFailuresShared(request, email);
    return token;
  } catch (error) {
    if (email && error instanceof DomainError && error.code === "FORBIDDEN") {
      await recordLoginFailureShared(request, email, LOGIN_WINDOW_MS);
    }
    throw error;
  }
}

export async function POST(request: Request) {
  try {
    const body = await readJson<{ email?: string; password?: string }>(request);
    const email = typeof body.email === "string" ? body.email : null;
    if (email) {
      const limited = await loginRateLimit(request, email, limitsPerMinute().auth, LOGIN_WINDOW_MS);
      if (limited) return limited;
    }
    const token = await loginCountingFailures(request, email, body.password, request.headers.get("user-agent"));
    const res = NextResponse.json({ ok: true });
    res.headers.set("set-cookie", withSecure(sessionSetCookieHeader(token), request));
    return res;
  } catch (error) {
    return errorToResponse(error);
  }
}
