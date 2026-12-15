import { getCurrentUser } from "@/lib/session";
import { t } from "@/lib/i18n";
import { PageHeader } from "@/components/ui";

type Role = "REQUESTER" | "MANAGER" | "FINANCE" | "ADMIN";

/** Returns the current user when their role may manage this page, else null.
 *  The API enforces the same roles; this keeps the page from rendering forms
 *  that would only fail. */
export async function userWithRole(roles: readonly Role[]) {
  const user = await getCurrentUser();
  return user && roles.includes(user.role) ? user : null;
}

export function NoAccess({ title, who }: { title: string; who: string }) {
  return (
    <div>
      <PageHeader title={title} />
      <p className="rounded-xl bg-white p-6 shadow-sm border border-gray-100 text-gray-500">
        {t("admin.no_access", { who })}
      </p>
    </div>
  );
}
