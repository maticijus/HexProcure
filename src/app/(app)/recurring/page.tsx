"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { CategorySelect, type CategoryOption } from "@/components/CategorySelect";
import { enumLabel, t } from "@/lib/i18n";
import { formatDateValue } from "@/lib/format";
import { BTN_PRIMARY, BTN_SECONDARY, PageHeader } from "@/components/ui";

interface TemplateRow {
  id: string;
  name: string;
  cadence: string;
  nextRunDate: string;
  active: boolean;
}

const inputCls =
  "mt-1 w-full rounded-lg border border-[#8c8c8c] bg-white px-3 py-1.5 min-h-9 text-[13px]";
const labelCls = "block text-xs font-medium text-gray-700";

export default function RecurringPage() {
  const router = useRouter();
  const [templates, setTemplates] = useState<TemplateRow[]>([]);
  const [options, setOptions] = useState<{ suppliers: { id: string; name: string }[]; costCenters: { id: string; name: string }[]; categories: CategoryOption[] }>({ suppliers: [], costCenters: [], categories: [] });
  const [form, setForm] = useState({
    name: "",
    supplierId: "",
    costCenterId: "",
    cadence: "MONTHLY",
    nextRunDate: new Date().toISOString().slice(0, 10),
    description: "",
    categoryId: "",
    quantity: 1,
    unitPriceMinor: "",
  });
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [templatesTick, setTemplatesTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/v1/order-templates")
      .then((r) => r.json())
      .then((d) => {
        if (!cancelled) setTemplates(d.templates ?? []);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [templatesTick]);

  useEffect(() => {
    fetch("/api/v1/meta/options")
      .then((r) => r.json())
      .then((d) => setOptions({ ...d, categories: d.categories ?? [] }))
      .catch(() => {});
  }, []);

  async function create() {
    setBusy(true);
    setMessage(null);
    const res = await fetch("/api/v1/order-templates", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: form.name,
        supplierId: form.supplierId,
        costCenterId: form.costCenterId,
        cadence: form.cadence,
        nextRunDate: form.nextRunDate,
        lines: [
          {
            description: form.description,
            categoryId: form.categoryId || undefined,
            quantity: form.quantity,
            unitPriceMinor: Math.round(parseFloat(form.unitPriceMinor || "0") * 100),
          },
        ],
      }),
    });
    if (res.status === 201) {
      setMessage(t("recurring.template_created"));
      setTemplatesTick((n) => n + 1);
      router.refresh();
    } else {
      const d = await res.json().catch(() => null);
      setMessage(d?.error?.message ?? t("recurring.creation_failed"));
    }
    setBusy(false);
  }

  async function runNow() {
    if (!confirm(t("recurring.confirm_run"))) return;
    setBusy(true);
    const res = await fetch("/api/v1/order-templates/run", { method: "POST" });
    const data = await res.json().catch(() => ({}));
    setMessage(res.ok ? t("recurring.generated", { count: data.created }) : data?.error?.message ?? t("recurring.run_failed"));
    setBusy(false);
    router.refresh();
  }

  return (
    <div>
      <PageHeader title={t("recurring.recurring_orders")} />
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-8">
      <div>
        <div className="rounded-xl bg-white shadow-sm border border-gray-100 divide-y divide-gray-100">
          {templates.map((tpl) => (
            <div key={tpl.id} className="px-5 py-3 flex items-center justify-between">
              <div>
                <div className="text-[13px] font-medium">{tpl.name}</div>
                <div className="text-xs text-gray-500">
                  {t("recurring.schedule_line", { cadence: enumLabel("cadence", tpl.cadence), date: formatDateValue(tpl.nextRunDate) })}
                </div>
              </div>
              <span
                className={`inline-flex items-center h-6 rounded-full text-[11.5px] ${
                  tpl.active ? "text-gray-500" : "bg-gray-50 px-[9px] text-gray-600"
                }`}
              >
                {tpl.active ? t("recurring.active") : t("recurring.paused")}
              </span>
            </div>
          ))}
          {templates.length === 0 && (
            <p className="px-5 py-6 text-center text-[13px] text-gray-400">{t("recurring.no_templates_yet")}</p>
          )}
        </div>
        <button
          onClick={runNow}
          disabled={busy}
          className={`${BTN_SECONDARY} mt-4`}
        >
          {t("recurring.run_due_templates_now")}
        </button>
        {message && <p className="mt-3 text-[13px] text-gray-600">{message}</p>}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          create();
        }}
        className="rounded-xl bg-white p-5 shadow-sm border border-gray-100 space-y-4 self-start"
      >
        <h2 className="text-sm font-semibold">{t("recurring.new_template")}</h2>
        <label className={labelCls}>
          {t("common.name")}
          <input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={inputCls} placeholder={t("recurring.saas_renewals")} />
        </label>
        <label className={labelCls}>
          {t("common.supplier")}
          <select required value={form.supplierId} onChange={(e) => setForm({ ...form, supplierId: e.target.value })} className={inputCls}>
            <option value="">{t("common.select")}</option>
            {options.suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
        <label className={labelCls}>
          {t("common.cost_center")}
          <select required value={form.costCenterId} onChange={(e) => setForm({ ...form, costCenterId: e.target.value })} className={inputCls}>
            <option value="">{t("common.select")}</option>
            {options.costCenters.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <div className="grid grid-cols-2 gap-4">
          <label className={labelCls}>
            {t("recurring.cadence")}
            <select value={form.cadence} onChange={(e) => setForm({ ...form, cadence: e.target.value })} className={inputCls}>
              <option value="MONTHLY">{t("recurring.monthly")}</option>
              <option value="QUARTERLY">{t("recurring.quarterly")}</option>
              <option value="YEARLY">{t("recurring.yearly")}</option>
            </select>
          </label>
          <label className={labelCls}>
            {t("recurring.first_run")}
            <input type="date" required value={form.nextRunDate} onChange={(e) => setForm({ ...form, nextRunDate: e.target.value })} className={inputCls} />
          </label>
        </div>
        <label className={labelCls}>
          {t("recurring.line_description")}
          <input required value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} className={inputCls} />
        </label>
        <label className={labelCls}>
          {t("categories.category")}
          <CategorySelect value={form.categoryId} categories={options.categories} onChange={(categoryId) => setForm({ ...form, categoryId })} />
        </label>
        <div className="grid grid-cols-2 gap-4">
          <label className={labelCls}>
            {t("common.quantity")}
            <input type="number" min={1} value={form.quantity} onChange={(e) => setForm({ ...form, quantity: parseInt(e.target.value) })} className={inputCls} />
          </label>
          <label className={labelCls}>
            {t("recurring.unit_price")}
            <input type="number" step="0.01" min="0" required value={form.unitPriceMinor} onChange={(e) => setForm({ ...form, unitPriceMinor: e.target.value })} className={inputCls} />
          </label>
        </div>
        <button type="submit" disabled={busy} className={`${BTN_PRIMARY} w-full`}>
          {t("recurring.create_template")}
        </button>
      </form>
      </div>
    </div>
  );
}
