"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { USER_ROLES } from "@/components/admin/user-roles";
import { INPUT, ErrorNote, BTN_PRIMARY } from "@/components/ui";
import { postJson } from "@/lib/client-api";
import { enumLabel, t } from "@/lib/i18n";

export function UserCreateForm() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("REQUESTER");
  const [password, setPassword] = useState("");
  const [invite, setInvite] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const created = await postJson<{ id: string }>("/api/v1/users", {
      name,
      email,
      role,
      ...(invite || !password ? {} : { password }),
    });
    if (!created.ok) return setError(created.message);
    if (invite) {
      const sent = await postJson(`/api/v1/users/${created.body.id}/invitation`);
      if (!sent.ok) {
        router.refresh();
        return setError(t("admin.users_invite_failed", { reason: sent.message }));
      }
    }
    setName("");
    setEmail("");
    setPassword("");
    setInvite(false);
    router.refresh();
  }

  return (
    <form onSubmit={submit} className="space-y-4 rounded-xl bg-white p-6 shadow-sm border border-gray-100 mb-6">
      <h2 className="text-sm font-semibold">{t("admin.users_add")}</h2>
      <div className="grid gap-4 sm:grid-cols-4">
        <label className="block text-xs font-medium text-gray-700">
          {t("common.name")}
          <input required value={name} onChange={(e) => setName(e.target.value)} className={INPUT} />
        </label>
        <label className="block text-xs font-medium text-gray-700">
          {t("common.email")}
          <input required type="email" value={email} onChange={(e) => setEmail(e.target.value)} className={INPUT} />
        </label>
        <label className="block text-xs font-medium text-gray-700">
          {t("admin.users_role")}
          <select value={role} onChange={(e) => setRole(e.target.value)} className={INPUT}>
            {USER_ROLES.map((r) => (
              <option key={r} value={r}>{enumLabel("role", r)}</option>
            ))}
          </select>
        </label>
        <label className="block text-xs font-medium text-gray-700">
          {t("admin.users_password")}
          <input
            type="password"
            minLength={8}
            maxLength={200}
            autoComplete="new-password"
            disabled={invite}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className={INPUT}
          />
        </label>
      </div>
      <label className="flex items-center gap-2 text-xs font-medium text-gray-700">
        <input type="checkbox" checked={invite} onChange={(e) => setInvite(e.target.checked)} />
        {t("admin.users_send_invitation")}
      </label>
      <p className="text-xs text-gray-500">{t("admin.users_password_hint")}</p>
      {error && <ErrorNote message={error} />}
      <button type="submit" className={BTN_PRIMARY}>{t("admin.users_create")}</button>
    </form>
  );
}
