import { ForgotPasswordForm } from "./ForgotPasswordForm";
import { resolveLocale } from "@/lib/i18n/request";

export default async function ForgotPasswordPage() {
  await resolveLocale();
  return <ForgotPasswordForm />;
}
