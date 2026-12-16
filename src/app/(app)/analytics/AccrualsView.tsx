import { formatMoney } from "@/lib/format";
import { accrualsReport, type AccrualsGroupBy } from "@/lib/services/accruals";
import { isValidIsoDate } from "@/domain/dates";
import { t } from "@/lib/i18n";
import { BTN_PRIMARY, INPUT, TABLE_HEAD } from "@/components/ui";

export async function AccrualsView({ group, asOf }: { group?: string; asOf?: string }) {
  const groupBy: AccrualsGroupBy = group === "costCenter" ? "costCenter" : "supplier";
  const asOfInvalid = asOf !== undefined && asOf !== "" && !isValidIsoDate(asOf);
  const validAsOf = asOf && !asOfInvalid ? asOf : undefined;
  const { totals, rows } = asOfInvalid ? { totals: [], rows: [] } : await accrualsReport({ groupBy, asOf: validAsOf });
  const label = groupBy === "supplier" ? t("common.supplier") : t("common.cost_center");

  return (
    <div>
      <h2 className="text-[15px] font-semibold mb-4">{t("analytics.accruals_title")}</h2>
      <form method="get" className="flex flex-wrap items-end gap-3 mb-4 text-[13px]">
        <input type="hidden" name="by" value="accruals" />
        <label className="flex flex-col gap-1">
          {t("analytics.as_of")}
          <input type="date" name="asOf" defaultValue={validAsOf ?? ""} className={INPUT} />
        </label>
        <label className="flex flex-col gap-1">
          {t("analytics.group_by")}
          <select name="group" defaultValue={groupBy} className={INPUT}>
            <option value="supplier">{t("common.supplier")}</option>
            <option value="costCenter">{t("common.cost_center")}</option>
          </select>
        </label>
        <button type="submit" className={BTN_PRIMARY}>{t("analytics.accruals_apply")}</button>
      </form>

      {asOfInvalid && (
        <p role="alert" className="mb-4 text-[13px] text-red-600">{t("analytics.as_of_invalid")}</p>
      )}

      <div className="grid gap-4 sm:grid-cols-2 mb-6">
        {totals.map((total) => (
          <div key={total.currency} data-testid={`accrual-total-${total.currency}`} className="rounded-xl bg-white p-5 shadow-sm border border-gray-100">
            <div className="text-xs text-gray-500 mb-2">{total.currency}</div>
            <div className="flex justify-between text-[13px]">
              <span>{t("analytics.received_not_invoiced")}</span>
              <span className="font-medium">{formatMoney(total.receivedNotInvoicedMinor, total.currency)}</span>
            </div>
            <div className="flex justify-between text-[13px] mt-1">
              <span>{t("analytics.open_commitment")}</span>
              <span className="font-medium">{formatMoney(total.openCommitmentMinor, total.currency)}</span>
            </div>
          </div>
        ))}
      </div>

      <div className="rounded-xl overflow-x-auto shadow-sm border border-gray-100 bg-white">
        <table className="w-full text-[13px]">
          <thead>
            <tr className={TABLE_HEAD}>
              <th className="px-5 py-3">{label}</th>
              <th className="px-5 py-3">{t("analytics.received_not_invoiced")}</th>
              <th className="px-5 py-3">{t("analytics.open_commitment")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={`${r.key}|${r.currency}`} className="border-t border-gray-100">
                <td className="px-5 py-3 font-medium">{r.key}</td>
                <td className="px-5 py-3">{formatMoney(r.receivedNotInvoicedMinor, r.currency)}</td>
                <td className="px-5 py-3">{formatMoney(r.openCommitmentMinor, r.currency)}</td>
              </tr>
            ))}
            {rows.length === 0 && !asOfInvalid && (
              <tr>
                <td colSpan={3} className="px-5 py-8 text-center text-gray-400">{t("analytics.accruals_empty")}</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="mt-3 text-xs text-gray-500">{t("analytics.accruals_note")}</p>
    </div>
  );
}
