"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ErrorNote, BTN_PRIMARY, BTN_SECONDARY } from "@/components/ui";
import { postJson } from "@/lib/client-api";
import { t } from "@/lib/i18n";

export function LoadStarterButton() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    setBusy(true);
    setError(null);
    const result = await postJson<{ created: number; skipped: number }>("/api/v1/categories/starter");
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setNote(t("categories.starter_result", result.body));
    router.refresh();
  }

  return (
    <div className="mb-6 flex flex-wrap items-center gap-4 rounded-xl border border-gray-100 bg-white p-4 shadow-sm">
      <button
        type="button"
        onClick={load}
        disabled={busy}
        className={BTN_SECONDARY}
      >
        {busy ? t("categories.loading") : t("categories.load_starter")}
      </button>
      <span className="text-[13px] text-gray-500">{t("categories.load_starter_help")}</span>
      {note && <span role="status" className="text-[13px] font-medium text-green-700">{note}</span>}
      <ErrorNote message={error} />
    </div>
  );
}

export interface SupplierChoice {
  id: string;
  name: string;
}

/** One row per active supplier: tick it to link, then mark preferred. Saves the whole list. */
export function CategorySuppliersEditor({
  categoryId,
  categoryName,
  suppliers,
  initial,
}: {
  categoryId: string;
  categoryName: string;
  suppliers: SupplierChoice[];
  initial: { supplierId: string; preferred: boolean }[];
}) {
  const router = useRouter();
  const [linked, setLinked] = useState(() => new Map(initial.map((i) => [i.supplierId, i.preferred])));
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  function toggleLink(id: string, on: boolean) {
    const next = new Map(linked);
    if (on) next.set(id, false);
    else next.delete(id);
    setLinked(next);
  }

  async function save() {
    setBusy(true);
    setError(null);
    setNote(null);
    const body = { suppliers: [...linked].map(([supplierId, preferred]) => ({ supplierId, preferred })) };
    const result = await postJson(`/api/v1/categories/${categoryId}/suppliers`, body);
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setNote(t("categories.saved"));
    router.refresh();
  }

  return (
    <div className="mb-6 space-y-3 rounded-xl border border-gray-100 bg-white p-6 shadow-sm">
      <h2 className="text-sm font-semibold">{t("categories.suppliers_of", { name: categoryName })}</h2>
      <p className="text-[13px] text-gray-500">{t("categories.suppliers_help")}</p>
      <ul className="divide-y divide-gray-100 text-[13px]">
        {suppliers.map((s) => (
          <li key={s.id} className="flex items-center gap-6 py-2">
            <label className="flex flex-1 items-center gap-2">
              <input
                type="checkbox"
                aria-label={t("categories.link_supplier", { name: s.name })}
                checked={linked.has(s.id)}
                onChange={(e) => toggleLink(s.id, e.target.checked)}
              />
              {s.name}
            </label>
            <label className="flex items-center gap-2 text-gray-600">
              <input
                type="checkbox"
                aria-label={t("categories.preferred_supplier", { name: s.name })}
                disabled={!linked.has(s.id)}
                checked={linked.get(s.id) ?? false}
                onChange={(e) => setLinked(new Map(linked).set(s.id, e.target.checked))}
              />
              {t("categories.preferred")}
            </label>
          </li>
        ))}
      </ul>
      <ErrorNote message={error} />
      <div className="flex items-center gap-4">
        <button
          type="button"
          onClick={save}
          disabled={busy}
          className={BTN_PRIMARY}
        >
          {busy ? t("admin.saving") : t("categories.save_suppliers")}
        </button>
        <a href="/admin/categories" className="text-[13px] text-gray-500 hover:underline">{t("admin.cancel")}</a>
        {note && <span role="status" className="text-[13px] font-medium text-green-700">{note}</span>}
      </div>
    </div>
  );
}
