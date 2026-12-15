import { StatusPill, TABLE_HEAD } from "@/components/ui";
import { formatDateValue, formatMoney } from "@/lib/format";
import { t } from "@/lib/i18n";
import type { RfqDetail } from "@/lib/services/sourcing";
import { QuoteActions } from "./QuoteActions";

interface Props {
  rfq: RfqDetail;
  canAward: boolean;
  canWithdraw: boolean;
  costCenters: { id: string; name: string }[] | null;
}

const BEST_CELL = "bg-green-50 font-semibold ring-1 ring-inset ring-green-600";

function Marker({ children }: { children: React.ReactNode }) {
  return <span className="ml-2 text-xs font-semibold text-green-800">✓ {children}</span>;
}

export function ComparisonTable({ rfq, canAward, canWithdraw, costCenters }: Props) {
  const money = (minor: number) => formatMoney(minor, rfq.currency);
  const columns = rfq.suppliers.map((s) => ({
    supplier: s,
    quote: rfq.quotes.find((q) => q.supplierId === s.supplierId),
    cmp: rfq.comparison.find((c) => c.supplierId === s.supplierId),
  }));
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[13px]" data-testid="comparison">
        <caption className="sr-only">{t("sourcing.comparison")}</caption>
        <thead>
          <tr className={TABLE_HEAD}>
            <th scope="col" className="px-5 py-3">{t("common.description")}</th>
            {columns.map(({ supplier, quote, cmp }) => (
              <th key={supplier.supplierId} scope="col" className="px-5 py-3 align-top normal-case tracking-normal">
                <div className="text-[13px] font-semibold text-gray-900">{supplier.name}</div>
                {quote ? (
                  <div className="mt-1 space-y-0.5 font-normal text-gray-600">
                    <div><StatusPill status={quote.status} /></div>
                    {cmp && !cmp.complete && <div className="font-semibold text-amber-700">{t("sourcing.incomplete")}</div>}
                    {cmp?.expired && <div className="font-semibold text-amber-700">{t("sourcing.expired")}</div>}
                    {quote.validUntil && <div>{t("sourcing.valid_until", { date: formatDateValue(quote.validUntil) })}</div>}
                    {quote.leadTimeDays !== null && <div>{t("sourcing.lead_time", { days: quote.leadTimeDays })}</div>}
                    {quote.enteredByAgent && <div className="font-semibold text-gray-800">{t("sourcing.entered_by_agent", { label: quote.enteredByAgent })}</div>}
                    {quote.notes && <div>{quote.notes}</div>}
                    {rfq.awardedQuoteId === quote.id && <div className="font-semibold text-green-800">✓ {t("sourcing.awarded")}</div>}
                  </div>
                ) : (
                  <div className="mt-1 font-normal text-gray-400">{t("sourcing.no_quote")}</div>
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rfq.lines.map((line) => (
            <tr key={line.id} className="border-t border-gray-100">
              <th scope="row" className="px-5 py-3 text-left font-medium">{line.description} × {line.quantity}{line.unit ? ` ${line.unit}` : ""}</th>
              {columns.map(({ supplier, quote, cmp }) => {
                const price = quote?.prices[line.id];
                const best = cmp?.lowestLines.includes(line.id);
                return (
                  <td key={supplier.supplierId} className={`px-5 py-3 ${best ? BEST_CELL : ""}`}>
                    {price === undefined ? "-" : money(price)}
                    {best && <Marker>{t("sourcing.lowest")}</Marker>}
                  </td>
                );
              })}
            </tr>
          ))}
          <tr className="border-t-2 border-gray-200">
            <th scope="row" className="px-5 py-3 text-left font-semibold">{t("sourcing.total")}</th>
            {columns.map(({ supplier, cmp }) => (
              <td key={supplier.supplierId} data-testid={`total-${supplier.name}`} className={`px-5 py-3 font-semibold ${cmp?.lowestTotal ? BEST_CELL : ""}`}>
                {cmp?.totalMinor == null ? "-" : money(cmp.totalMinor)}
                {cmp?.lowestTotal && <Marker>{t("sourcing.lowest_total")}</Marker>}
              </td>
            ))}
          </tr>
          {(canAward || canWithdraw) && (
            <tr className="border-t border-gray-100">
              <td />
              {columns.map(({ supplier, quote, cmp }) => (
                <td key={supplier.supplierId} className="px-5 py-3 align-top">
                  {quote && quote.status === "RECEIVED" && (
                    <QuoteActions
                      rfqId={rfq.id}
                      quoteId={quote.id}
                      supplier={supplier.name}
                      canAward={canAward && !!cmp?.complete}
                      canWithdraw={canWithdraw}
                      costCenters={costCenters}
                      expiredOn={cmp?.expired ? quote.validUntil : null}
                    />
                  )}
                </td>
              ))}
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
