import { t } from "@/lib/i18n";
import { AuthCard } from "./AuthCard";
import { SetPasswordForm } from "./SetPasswordForm";
import { resolveLocale } from "@/lib/i18n/request";

export default async function ResetPasswordPage() {
  await resolveLocale();
  return (
    <AuthCard title={t("login.reset_title")}>
      <SetPasswordForm endpoint="/api/v1/auth/password-reset/confirm" doneText={t("login.reset_done")} />
    </AuthCard>
  );
}
