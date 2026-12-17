"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { USER_ROLES } from "@/components/admin/user-roles";
import { INPUT } from "@/components/ui";
import { postJson, sendJson } from "@/lib/client-api";
import { enumLabel, t } from "@/lib/i18n";

interface Props {
  user: { id: string; name: string; role: string; deactivated: boolean; hasPassword: boolean };
  isSelf: boolean;
}

/** Renders the role, status and action cells of one user row. */
export function UserRowActions({ user, isSelf }: Props) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function patch(payload: Record<string, unknown>) {
    setError(null);
    const result = await sendJson("PATCH", `/api/v1/users/${user.id}`, payload);
    if (!result.ok) return setError(result.message);
    router.refresh();
  }

  async function resend() {
    setError(null);
    setNotice(null);
    const result = await postJson(`/api/v1/users/${user.id}/invitation`);
    if (!result.ok) return setError(result.message);
    setNotice(t("admin.users_invitation_sent"));
  }

  const pending = !user.hasPassword && !user.deactivated;
  return (
    <>
      <td className="px-5 py-3">
        <select
          aria-label={t("admin.users_role_for", { name: user.name })}
          value={user.role}
          disabled={isSelf}
          onChange={(e) => patch({ role: e.target.value })}
          className={INPUT}
        >
          {USER_ROLES.map((r) => (
            <option key={r} value={r}>{enumLabel("role", r)}</option>
          ))}
        </select>
      </td>
      <td className="px-5 py-3">
        {user.deactivated ? t("admin.users_deactivated") : pending ? t("admin.users_invitation_pending") : t("admin.users_active")}
      </td>
      <td className="px-5 py-3">
        {pending && (
          <button type="button" onClick={resend} className="mr-3 text-[13px] font-semibold text-[var(--brand)] hover:underline">
            {t("admin.users_resend_invitation")}
          </button>
        )}
        {!isSelf && (
          <button
            type="button"
            onClick={() => patch({ active: user.deactivated })}
            className="text-[13px] font-semibold text-red-600 hover:underline"
          >
            {user.deactivated ? t("admin.users_reactivate") : t("admin.users_deactivate")}
          </button>
        )}
        {notice && <span className="ml-2 text-xs text-green-700">{notice}</span>}
        {error && <span className="ml-2 text-xs text-red-600">{error}</span>}
      </td>
    </>
  );
}
