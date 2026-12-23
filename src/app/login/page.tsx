import { LoginForm } from "./LoginForm";
import { resolveLocale } from "@/lib/i18n/request";

export default async function LoginPage() {
  await resolveLocale();
  return <LoginForm />;
}
