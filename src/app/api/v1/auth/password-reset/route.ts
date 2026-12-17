import { after, NextResponse } from "next/server";
import { requestPasswordReset } from "@/lib/services/auth-tokens-flows";

/** Always 200 with the same body. The lookup, the token and the mail run after the response is sent. */
export async function POST(request: Request) {
  const body: unknown = await request.json().catch(() => null);
  const email = typeof body === "object" && body !== null ? (body as { email?: unknown }).email : undefined;
  after(() => requestPasswordReset(email));
  return NextResponse.json({ ok: true });
}
