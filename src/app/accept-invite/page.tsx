import { t } from "@/lib/i18n";
import { AuthCard } from "@/app/reset-password/AuthCard";
import { SetPasswordForm } from "@/app/reset-password/SetPasswordForm";

export default function AcceptInvitePage() {
  return (
    <AuthCard title={t("login.accept_title")}>
      <p className="mb-4 text-[13px] text-gray-500">{t("login.accept_intro")}</p>
      <SetPasswordForm endpoint="/api/v1/auth/invitations/accept" doneText={t("login.accept_done")} />
    </AuthCard>
  );
}
