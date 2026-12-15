"use client";

import { currencySymbol } from "@/lib/format";
import { INPUT } from "@/components/ui";
import { CategorySelect, type CategoryOption } from "@/components/CategorySelect";
import { t } from "@/lib/i18n";

export type LineKind = "GOODS" | "SERVICE";
export interface LineDraft {
  kind: LineKind;
  description: string;
  quantity: number;
  unitPrice: string;
  categoryId: string;
}

export const EMPTY_LINE: LineDraft = { kind: "GOODS", description: "", quantity: 1, unitPrice: "", categoryId: "" };

export { INPUT };
const LABEL = "block text-xs font-medium text-gray-700";

interface Props {
  line: LineDraft;
  index: number;
  currency: string;
  canRemove: boolean;
  categories: CategoryOption[];
  /** Selected supplier id ("" while none is chosen) and the names to show in the hint. */
  supplierId: string;
  supplierNames: Map<string, string>;
  onChange: (next: LineDraft) => void;
  onRemove: () => void;
}

export function RequisitionLineFields({ line, index, currency, canRemove, categories, supplierId, supplierNames, onChange, onRemove }: Props) {
  const symbol = currencySymbol(currency);
  const service = line.kind === "SERVICE";
  const set = (patch: Partial<LineDraft>) => onChange({ ...line, ...patch });
  const preferred = categories.find((c) => c.id === line.categoryId)?.preferredSupplierIds ?? [];
  const hint = supplierId === "" ? preferred.flatMap((id) => supplierNames.get(id) ?? []).join(", ") : "";
  return (
    <fieldset className="space-y-3 rounded-xl border border-gray-100 p-4">
      <legend className="px-1 text-xs font-semibold text-gray-500">{t("requisitions.line_n", { n: index + 1 })}</legend>
      <label className={LABEL}>
        {t("common.description")}
        <input required value={line.description} onChange={(e) => set({ description: e.target.value })} className={INPUT} placeholder={t("requisitions.what_are_you_buying")} />
      </label>
      <div>
        <label className={LABEL}>
          {t("categories.category")}
          <CategorySelect value={line.categoryId} categories={categories} onChange={(categoryId) => set({ categoryId })} />
        </label>
        {hint && <p data-testid="preferred-hint" className="mt-1 text-xs text-gray-500">{t("categories.preferred_hint", { names: hint })}</p>}
      </div>
      <div className="grid grid-cols-3 gap-4">
        <label className={LABEL}>
          {t("common.kind")}
          <select value={line.kind} onChange={(e) => set({ kind: e.target.value as LineKind })} className={INPUT}>
            <option value="GOODS">{t("requisitions.goods")}</option>
            <option value="SERVICE">{t("requisitions.service")}</option>
          </select>
        </label>
        <label className={LABEL}>
          {service ? t("requisitions.total_amount", { symbol }) : t("requisitions.quantity")}
          <input type="number" min={1} required value={line.quantity} onChange={(e) => set({ quantity: parseInt(e.target.value) || 0 })} className={INPUT} />
        </label>
        <label className={LABEL}>
          {service ? t("requisitions.ordered_amount", { symbol }) : t("requisitions.unit_price", { symbol })}
          <input type="number" step="0.01" min="0" required value={line.unitPrice} onChange={(e) => set({ unitPrice: e.target.value })} className={INPUT} placeholder="0.00" />
        </label>
      </div>
      {canRemove && (
        <button type="button" onClick={onRemove} aria-label={t("requisitions.remove_line_n", { n: index + 1 })} className="text-xs text-red-600 hover:underline">
          {t("requisitions.remove_line")}
        </button>
      )}
    </fieldset>
  );
}
