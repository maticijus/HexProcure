"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CONTRACT_TYPES } from "@/domain/contracts";
import { CategorySelect, type CategoryOption } from "@/components/CategorySelect";
import { ErrorNote, BTN_PRIMARY } from "@/components/ui";
import { sendJson } from "@/lib/client-api";
import { SUPPORTED_CURRENCIES, toMajorUnitsInput, toMinorUnits } from "@/lib/format";
import { enumLabel, t } from "@/lib/i18n";

export interface ContractFormValues {
  supplierId: string;
  title: string;
  type: string;
  startDate: string;
  endDate: string | null;
  noticePeriodDays: number | null;
  autoRenew: boolean;
  renewalTermMonths: number | null;
  totalValueMinor: number | null;
  currency: string;
  ownerUserId: string;
  costCenterId: string | null;
  notes: string | null;
  categoryId: string | null;
}

interface Option { id: string; name: string }
interface Props {
  contractId?: string;
  initial?: ContractFormValues;
  /** While ACTIVE only notes and owner can change. */
  limited?: boolean;
  suppliers: Option[];
  costCenters: Option[];
  users: Option[];
  categories: CategoryOption[];
}

const INPUT = "mt-1 w-full rounded-lg border border-[#8c8c8c] bg-white px-3 py-1.5 min-h-9 text-[13px] disabled:bg-gray-50 disabled:text-gray-500";
const LABEL = "block text-xs font-medium text-gray-700";
const EMPTY: ContractFormValues = {
  supplierId: "", title: "", type: "SERVICE", startDate: "", endDate: null, noticePeriodDays: null, autoRenew: false,
  renewalTermMonths: null, totalValueMinor: null, currency: "EUR", ownerUserId: "", costCenterId: null, notes: null, categoryId: null,
};

const toInt = (v: string) => (v === "" ? null : Number(v));

function toPayload(v: ContractFormValues, value: string) {
  return {
    ...v,
    endDate: v.endDate || null,
    costCenterId: v.costCenterId || null,
    categoryId: v.categoryId || null,
    notes: v.notes || null,
    renewalTermMonths: v.autoRenew ? v.renewalTermMonths : null,
    totalValueMinor: value.trim() === "" ? null : toMinorUnits(parseFloat(value), v.currency),
  };
}

export function ContractForm({ contractId, initial, limited = false, suppliers, costCenters, users, categories }: Props) {
  const router = useRouter();
  const [v, setV] = useState<ContractFormValues>(initial ?? EMPTY);
  const [value, setValue] = useState(initial?.totalValueMinor != null ? toMajorUnitsInput(initial.totalValueMinor, initial.currency) : "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<ContractFormValues>) => setV((cur) => ({ ...cur, ...patch }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const payload = limited ? { notes: v.notes || null, ownerUserId: v.ownerUserId, categoryId: v.categoryId || null } : toPayload(v, value);
    const result = contractId
      ? await sendJson<{ id: string }>("PATCH", `/api/v1/contracts/${contractId}`, payload)
      : await sendJson<{ id: string }>("POST", "/api/v1/contracts", payload);
    if (!result.ok) {
      setError(result.message);
      setBusy(false);
      return;
    }
    router.push(`/contracts/${result.body.id}`);
    router.refresh();
  }

  return (
    <form onSubmit={submit} className="space-y-5 rounded-xl bg-white p-6 shadow-sm border border-gray-100 max-w-2xl">
      {limited && <p className="text-[13px] text-gray-600">{t("contracts.only_notes_and_owner")}</p>}
      <label className={LABEL}>
        {t("common.supplier")}
        <select required disabled={limited} value={v.supplierId} onChange={(e) => set({ supplierId: e.target.value })} className={INPUT}>
          <option value="">{t("common.select")}</option>
          {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </label>
      <label className={LABEL}>
        {t("contracts.contract_title")}
        <input required disabled={limited} maxLength={200} value={v.title} onChange={(e) => set({ title: e.target.value })} className={INPUT} />
      </label>
      <div className="grid grid-cols-2 gap-4">
        <label className={LABEL}>
          {t("contracts.type")}
          <select disabled={limited} value={v.type} onChange={(e) => set({ type: e.target.value })} className={INPUT}>
            {CONTRACT_TYPES.map((c) => <option key={c} value={c}>{enumLabel("contractType", c)}</option>)}
          </select>
        </label>
        <label className={LABEL}>
          {t("contracts.owner")}
          <select required value={v.ownerUserId} onChange={(e) => set({ ownerUserId: e.target.value })} className={INPUT}>
            <option value="">{t("common.select")}</option>
            {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        </label>
        <label className={LABEL}>
          {t("contracts.starts")}
          <input type="date" required disabled={limited} value={v.startDate} onChange={(e) => set({ startDate: e.target.value })} className={INPUT} />
        </label>
        <label className={LABEL}>
          {t("contracts.ends")}
          <input type="date" disabled={limited} value={v.endDate ?? ""} onChange={(e) => set({ endDate: e.target.value || null })} className={INPUT} />
        </label>
        <label className={LABEL}>
          {t("contracts.notice_period_days")}
          <input type="number" min={0} max={3650} disabled={limited} value={v.noticePeriodDays ?? ""} onChange={(e) => set({ noticePeriodDays: toInt(e.target.value) })} className={INPUT} />
        </label>
        <label className={`${LABEL} flex items-center gap-2 pt-6`}>
          <input type="checkbox" disabled={limited} checked={v.autoRenew} onChange={(e) => set({ autoRenew: e.target.checked })} />
          {t("contracts.auto_renew")}
        </label>
        {v.autoRenew && (
          <label className={LABEL}>
            {t("contracts.renewal_term_months")}
            <input type="number" min={1} max={120} required disabled={limited} value={v.renewalTermMonths ?? ""} onChange={(e) => set({ renewalTermMonths: toInt(e.target.value) })} className={INPUT} />
          </label>
        )}
        <label className={LABEL}>
          {t("contracts.value_optional")}
          <input type="number" step="0.01" min="0" disabled={limited} value={value} onChange={(e) => setValue(e.target.value)} className={INPUT} />
        </label>
        <label className={LABEL}>
          {t("common.currency")}
          <select disabled={limited} value={v.currency} onChange={(e) => set({ currency: e.target.value })} className={INPUT}>
            {SUPPORTED_CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>
        <label className={LABEL}>
          {t("contracts.cost_center_optional")}
          <select disabled={limited} value={v.costCenterId ?? ""} onChange={(e) => set({ costCenterId: e.target.value || null })} className={INPUT}>
            <option value="">{t("contracts.no_cost_center")}</option>
            {costCenters.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <label className={LABEL}>
          {t("categories.field_category_optional")}
          <CategorySelect value={v.categoryId ?? ""} categories={categories} onChange={(id) => set({ categoryId: id || null })} />
        </label>
      </div>
      <label className={LABEL}>
        {t("contracts.notes")}
        <textarea rows={3} maxLength={2000} value={v.notes ?? ""} onChange={(e) => set({ notes: e.target.value })} className={INPUT} />
      </label>
      <ErrorNote message={error} />
      <button type="submit" disabled={busy} className={BTN_PRIMARY}>
        {busy ? t("contracts.saving") : t("contracts.save")}
      </button>
    </form>
  );
}
