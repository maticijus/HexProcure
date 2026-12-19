"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { EMPTY_LINE, INPUT, RequisitionLineFields, type LineDraft } from "@/components/RequisitionLineFields";
import type { CategoryOption } from "@/components/CategorySelect";
import { ErrorNote, BTN_PRIMARY, PageHeader } from "@/components/ui";
import { postJson, sendJson } from "@/lib/client-api";
import { SUPPORTED_CURRENCIES, formatMoney, toMinorUnits } from "@/lib/format";
import { sumLinesMinor } from "@/lib/ui-text";
import { t } from "@/lib/i18n";

interface Option {
  id: string;
  name: string;
}

const LABEL = "block text-xs font-medium text-gray-700";

function toApiLines(lines: LineDraft[], currency: string) {
  return lines.map((l) => ({
    description: l.description,
    quantity: l.quantity,
    unitPriceMinor: toMinorUnits(parseFloat(l.unitPrice), currency),
    kind: l.kind,
    categoryId: l.categoryId || undefined,
  }));
}

function draftTotal(lines: LineDraft[], currency: string): number {
  const priced = lines.map((l) => ({
    quantity: l.quantity,
    unitPriceMinor: toMinorUnits(parseFloat(l.unitPrice) || 0, currency),
  }));
  return sumLinesMinor(priced);
}

export interface RequisitionFormInitial {
  id: string;
  supplierId: string;
  costCenterId: string;
  currency: string;
  clientReference: string | null;
  lines: LineDraft[];
}

export function RequisitionForm({ initial }: { initial?: RequisitionFormInitial }) {
  const router = useRouter();
  const [suppliers, setSuppliers] = useState<Option[]>([]);
  const [costCenters, setCostCenters] = useState<Option[]>([]);
  const [categories, setCategories] = useState<CategoryOption[]>([]);
  const [supplierId, setSupplierId] = useState(initial?.supplierId ?? "");
  const [costCenterId, setCostCenterId] = useState(initial?.costCenterId ?? "");
  const [currency, setCurrency] = useState<string>(initial?.currency ?? "EUR");
  const [lines, setLines] = useState<LineDraft[]>(initial?.lines ?? [EMPTY_LINE]);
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
    const payload = {
      supplierId,
      costCenterId,
      currency,
      ...(initial?.clientReference ? { clientReference: initial.clientReference } : {}),
      lines: toApiLines(lines, currency),
    };
    const result = initial
      ? await sendJson("PATCH", `/api/v1/requisitions/${initial.id}`, payload)
      : await postJson("/api/v1/requisitions", payload);
    if (result.ok) {
      router.push(initial ? `/requisitions/${initial.id}` : "/requisitions");
      router.refresh();
      return;
    }
    setError(result.message);
    setBusy(false);
  }

  const updateLine = (i: number, next: LineDraft) => setLines((ls) => ls.map((l, j) => (j === i ? next : l)));
  const removeLine = (i: number) => setLines((ls) => ls.filter((_, j) => j !== i));

  return (
    <div>
      <PageHeader title={t(initial ? "requisitions.edit_requisition" : "requisitions.new_requisition")} />
      <form onSubmit={submit} className="max-w-2xl space-y-5 rounded-xl bg-white p-6 shadow-sm border border-gray-100">
        <label className={LABEL}>
          {t("common.supplier")}
          <select required value={supplierId} onChange={(e) => setSupplierId(e.target.value)} className={INPUT}>
            <option value="">{t("requisitions.select_supplier")}</option>
            {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
        <label className={LABEL}>
          {t("requisitions.cost_center")}
          <select required value={costCenterId} onChange={(e) => setCostCenterId(e.target.value)} className={INPUT}>
            <option value="">{t("requisitions.select_cost_center")}</option>
            {costCenters.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <label className={LABEL}>
          {t("requisitions.currency")}
          <select value={currency} onChange={(e) => setCurrency(e.target.value)} className={INPUT}>
            {SUPPORTED_CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>
        {lines.map((line, i) => (
          <RequisitionLineFields
            key={i}
            line={line}
            index={i}
            currency={currency}
            canRemove={lines.length > 1}
            categories={categories}
            supplierId={supplierId}
            supplierNames={new Map(suppliers.map((s) => [s.id, s.name]))}
            onChange={(next) => updateLine(i, next)}
            onRemove={() => removeLine(i)}
          />
        ))}
        <button type="button" onClick={() => setLines((ls) => [...ls, EMPTY_LINE])} className="text-[13px] font-semibold text-[var(--brand)] hover:underline">
          {t("requisitions.add_line")}
        </button>
        <div className="flex justify-between text-[13px] font-semibold">
          <span>{t("common.total")}</span>
          <span data-testid="requisition-total">{formatMoney(draftTotal(lines, currency), currency)}</span>
        </div>
        <ErrorNote message={error} />
        <button
          type="submit"
          disabled={busy}
          className={`${BTN_PRIMARY} w-full`}
        >
          {busy ? t(initial ? "requisitions.saving" : "requisitions.submitting") : t(initial ? "requisitions.save_changes" : "requisitions.create_requisition")}
        </button>
      </form>
    </div>
  );
}
