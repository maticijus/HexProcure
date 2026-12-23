import { redirect } from "next/navigation";
import { resolveLocale } from "@/lib/i18n/request";

// Signed-out visitors never reach this page: proxy sends them to /login.
export default async function Home() {
  await resolveLocale();
  redirect("/dashboard");
}
