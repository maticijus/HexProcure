import type { MatchException, MatchExceptionType } from "@/domain/matching";
import { t } from "@/lib/i18n";

const MONEY_TYPES: readonly MatchExceptionType[] = ["PRICE_MISMATCH", "OVER_INVOICED_AMOUNT", "SERVICE_NOT_ACCEPTED"];

/** The sentence under "Expected vs actual". Built from the stored figures so the amounts use the
 *  order's currency; rows saved before figures existed show their stored English sentence. */
export function exceptionSentence(x: MatchException, money: (minor: number) => string): string {
  if (x.type === "UNMATCHED_LINE") return t("invoices.exception_UNMATCHED_LINE");
  if (!x.figures) return x.detail;
  // A credit note cap is a quantity for goods and an amount otherwise; the stored row says which.
  const isMoney = MONEY_TYPES.includes(x.type) || (x as { basis?: string }).basis === "amount";
  const show = isMoney ? money : String;
  const vars = { actual: show(x.figures.actual), expected: show(x.figures.expected) };
  switch (x.type) {
    case "PRICE_MISMATCH": return t("invoices.exception_PRICE_MISMATCH", vars);
    case "QUANTITY_MISMATCH": return t("invoices.exception_QUANTITY_MISMATCH", vars);
    case "OVER_INVOICED": return t("invoices.exception_OVER_INVOICED", vars);
    case "OVER_INVOICED_AMOUNT": return t("invoices.exception_OVER_INVOICED_AMOUNT", vars);
    case "SERVICE_NOT_ACCEPTED": return t("invoices.exception_SERVICE_NOT_ACCEPTED", vars);
    case "OVER_CREDITED": return t("invoices.exception_OVER_CREDITED", vars);
  }
}
