import { NextResponse } from "next/server";
import { errorToResponse } from "@/lib/api/helpers";
import { readSmallJson } from "@/lib/api/small-json";
import { isLocale, LOCALE_COOKIE } from "@/lib/i18n";
import { DomainError } from "@/lib/services/p2p/shared";
import { withSecure } from "@/lib/cookie-secure";

const ONE_YEAR_SECONDS = 365 * 24 * 60 * 60;

// Public: the login page offers the switch. The proxy applies the origin check and the mutation limit.
export async function POST(request: Request) {
  try {
    const body = (await readSmallJson(request)) as { locale?: unknown } | null;
    const locale = body?.locale;
    if (!isLocale(locale)) throw new DomainError("VALIDATION", "Unknown locale");
    const res = NextResponse.json({ data: { locale } });
    const cookie = `${LOCALE_COOKIE}=${locale}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${ONE_YEAR_SECONDS}`;
    res.headers.set("set-cookie", withSecure(cookie, request));
    return res;
  } catch (error) {
    return errorToResponse(error);
  }
}
