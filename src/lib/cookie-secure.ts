// Not tied to TRUST_PROXY: a client that forges the header changes only its own cookie.
export function withSecure(cookie: string, request: Request): string {
  const forwarded = request.headers.get("x-forwarded-proto")?.split(",")[0].trim().toLowerCase();
  const secure = forwarded === "https" || new URL(request.url).protocol === "https:";
  return secure ? `${cookie}; Secure` : cookie;
}
