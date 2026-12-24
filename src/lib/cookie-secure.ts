// Not tied to TRUST_PROXY: a client that forges the header changes only its own cookie.
export function withSecure(cookie: string, request: Request): string {
  const forwarded = request.headers.get("x-forwarded-proto")?.split(",")[0].trim().toLowerCase();
  // The header wins: Next builds request.url from it and turns the chain "http, https" into an https: URL.
  const secure = forwarded ? forwarded === "https" : new URL(request.url).protocol === "https:";
  return secure ? `${cookie}; Secure` : cookie;
}
