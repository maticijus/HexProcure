"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { CategorySelect, type CategoryOption } from "@/components/CategorySelect";
import { INPUT } from "@/components/RequisitionLineFields";
import { ErrorNote, BTN_PRIMARY, PageHeader } from "@/components/ui";
import { postJson } from "@/lib/client-api";
import { SUPPORTED_CURRENCIES } from "@/lib/format";
import { t } from "@/lib/i18n";

interface Option {
  id: string;
  name: string;
}
interface LineDraft {
  description: string;
  quantity: number;
  unit: string;
}

const LABEL = "block text-xs font-medium text-gray-700";
const EMPTY_LINE: LineDraft = { description: "", quantity: 1, unit: "" };

export default function NewRfqPage() {
  const router = useRouter();
  const [suppliers, setSuppliers] = useState<Option[]>([]);
  const [costCenters, setCostCenters] = useState<Option[]>([]);
  const [categories, setCategories] = useState<CategoryOption[]>([]);
  const [categoryId, setCategoryId] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [currency, setCurrency] = useState<string>("EUR");
  const [dueDate, setDueDate] = useState("");
  const [costCenterId, setCostCenterId] = useState("");
  const [lines, setLines] = useState<LineDraft[]>([EMPTY_LINE]);
  const [invited, setInvited] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch("/api/v1/meta/options")
      .then((r) => r.json())
      .then((d) => {
        setSuppliers(d.suppliers ?? []);
        setCostCenters(d.costCenters ?? []);
        setCategories(d.categories ?? []);
      })
      .catch(() => {});
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const result = await postJson<{ id: string }>("/api/v1/rfqs", {
      title,
      description: description || null,
      currency,
      dueDate: dueDate || null,
      costCenterId: costCenterId || null,
      categoryId: categoryId || null,
      lines: lines.map((l) => ({ description: l.description, quantity: l.quantity, unit: l.unit || null })),
      supplierIds: invited,
    });
    if (result.ok) {
      router.push(`/sourcing/${result.body.id}`);
      router.refresh();
      return;
    }
    setError(result.message);
    setBusy(false);
  }

  const updateLine = (i: number, patch: Partial<LineDraft>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const toggle = (id: string) => setInvited((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));

  return (
    <div>
      <PageHeader title={t("sourcing.new_title")} />
      <form onSubmit={submit} className="max-w-2xl space-y-5 rounded-xl bg-white p-6 shadow-sm border border-gray-100">
        <label className={LABEL}>
          {t("sourcing.field_title")}
          <input required maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} className={INPUT} />
        </label>
        <label className={LABEL}>
          {t("sourcing.field_description")}
          <textarea value={description} maxLength={2000} onChange={(e) => setDescription(e.target.value)} className={INPUT} rows={2} />
        </label>
        <div className="grid grid-cols-3 gap-4">
          <label className={LABEL}>
            {t("common.currency")}
            <select value={currency} onChange={(e) => setCurrency(e.target.value)} className={INPUT}>
              {SUPPORTED_CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </label>
          <label className={LABEL}>
            {t("sourcing.field_due_date")}
            <input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} className={INPUT} />
          </label>
          <label className={LABEL}>
            {t("sourcing.field_cost_center")}
            <select value={costCenterId} onChange={(e) => setCostCenterId(e.target.value)} className={INPUT}>
              <option value="">{t("sourcing.cost_center_later")}</option>
              {costCenters.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
        </div>
        <label className={LABEL}>
          {t("categories.field_category_optional")}
          <CategorySelect value={categoryId} categories={categories} onChange={setCategoryId} />
        </label>
        {lines.map((line, i) => (
          <fieldset key={i} className="space-y-3 rounded-xl border border-gray-100 p-4">
            <legend className="px-1 text-xs font-semibold text-gray-500">{t("sourcing.line_n", { n: i + 1 })}</legend>
            <label className={LABEL}>
              {t("sourcing.line_description")}
              <input required maxLength={500} value={line.description} onChange={(e) => updateLine(i, { description: e.target.value })} className={INPUT} />
            </label>
            <div className="grid grid-cols-2 gap-4">
              <label className={LABEL}>
                {t("sourcing.line_quantity")}
                <input type="number" min={1} required value={line.quantity} onChange={(e) => updateLine(i, { quantity: parseInt(e.target.value) || 0 })} className={INPUT} />
              </label>
              <label className={LABEL}>
                {t("sourcing.line_unit")}
                <input maxLength={30} value={line.unit} onChange={(e) => updateLine(i, { unit: e.target.value })} className={INPUT} />
              </label>
            </div>
            {lines.length > 1 && (
              <button type="button" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))} aria-label={t("sourcing.remove_line_n", { n: i + 1 })} className="text-xs text-red-600 hover:underline">
                {t("requisitions.remove_line")}
              </button>
            )}
          </fieldset>
        ))}
        <button type="button" onClick={() => setLines((ls) => [...ls, EMPTY_LINE])} className="text-[13px] font-semibold text-[var(--brand)] hover:underline">
          {t("sourcing.add_line")}
        </button>
        <fieldset className="space-y-2">
          <legend className="text-xs font-medium text-gray-700">{t("sourcing.invite_suppliers")}</legend>
          {suppliers.map((s) => (
            <label key={s.id} className="flex items-center gap-2 text-[13px]">
              <input type="checkbox" checked={invited.includes(s.id)} onChange={() => toggle(s.id)} />
              {s.name}
            </label>
          ))}
        </fieldset>
        <ErrorNote message={error} />
        <button
          type="submit"
          disabled={busy || invited.length === 0}
          className={`${BTN_PRIMARY} w-full`}
        >
          {busy ? t("sourcing.creating") : t("sourcing.create")}
        </button>
      </form>
    </div>
  );
}
