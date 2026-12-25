import { NextResponse, type NextRequest } from "next/server";
import { checkCsrfOrigin, limitsPerMinute } from "@/lib/api/request-guards";
import { rateLimit } from "@/lib/api/rate-limit";
import { recordRateLimited } from "@/lib/services/agent-refusals";
import { demoBodyRefusal, demoLimit, isDemo, isDemoRefused } from "@/lib/demo/mode";

const PUBLIC_PATHS = [
  "/login",
  "/forgot-password",
  "/reset-password",
  "/accept-invite",
  "/api/v1/auth/login",
  "/api/v1/auth/register",
  "/api/v1/auth/password-reset",
  "/api/v1/auth/invitations/accept",
  "/api/health",
  "/api/v1/locale",
];
const PUBLIC_API_PATHS = [
  "/api/v1/auth/login",
  "/api/v1/auth/register",
  "/api/v1/auth/password-reset",
  "/api/v1/auth/invitations/accept",
];

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // security guards apply before anything else
  if (pathname.startsWith("/api/")) {
    const hasBearer = request.headers.has("authorization");
    const csrf = checkCsrfOrigin(request, { hasBearer });
    if (csrf) return csrf;
    const isAuth = PUBLIC_API_PATHS.some((p) => pathname.startsWith(p));
    const limits = limitsPerMinute();
    const isRead = request.method === "GET" || request.method === "HEAD";
    let limit = isAuth ? limits.auth : isRead ? limits.read : limits.mutation;
    if (isDemo()) limit = Math.min(limit, demoLimit(request.method, pathname));
    const limited = await rateLimit(request, limit, 60_000, isAuth ? "auth" : "api");
    if (limited) {
      await recordRateLimited(request);
      return limited;
    }
  }

  // before the public paths: self-registration and password reset are on the list
  if (isDemo()) {
    if (isDemoRefused(request.method, pathname)) {
      return NextResponse.json(
        { error: { code: "DEMO_MODE", message: "This action is turned off in the demo." } },
        { status: 403 },
      );
    }
    const body = demoBodyRefusal(request.method, pathname, request.headers);
    if (body) {
      return NextResponse.json({ error: { code: "VALIDATION", message: body.message } }, { status: body.status });
    }
  }

  if (PUBLIC_PATHS.some((p) => pathname.startsWith(p))) {
    return NextResponse.next();
  }
  // a token request carries no cookie; getActor verifies it and enforces its scopes
  const bearer = pathname.startsWith("/api/") && request.headers.has("authorization");
  if (!bearer && !request.cookies.get("hexprocure_session")?.value) {
    if (pathname.startsWith("/api/")) {
      return NextResponse.json(
        { error: { code: "FORBIDDEN", message: "Authentication required" } },
        { status: 403 },
      );
    }
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
