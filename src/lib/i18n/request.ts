import { cookies } from "next/headers";
import { LOCALE_COOKIE, pickLocale, setRequestLocale } from "./index";

/** The first line of every page, layout and generateMetadata: t() then speaks this request's language. */
export async function resolveLocale(): Promise<void> {
  setRequestLocale(pickLocale((await cookies()).get(LOCALE_COOKIE)?.value));
}
