import { Card } from "@/components/ui";
import { mergeCheckRows, type CheckRow } from "@/domain/en16931/rule-set-link";
import type { FactField } from "@/domain/invoice-rules/model";
import type { InvoiceEInvoiceCheck } from "@/lib/services/einvoice-check-read";
import type { RuleCheck } from "@/lib/services/invoice-rules-check";
import { formatDateValue } from "@/lib/format";
import { t } from "@/lib/i18n";

const levelWord = (level: CheckRow["level"]) =>
  level === "fatal" ? t("invoices.file_check_level_fatal") : level === "warning" ? t("invoices.file_check_level_warning") : t(`invoice_rules.level.${level}`);

/**
 * One list from two sources. Rule labels come from the rule list an ADMIN owns and sentences from the rule table:
 * always rendered as text. `ruleFields` gives the fields each rule set rule reads, by rule key.
 */
export function InvoiceRuleCheck({
  ruleCheck,
  einvoiceCheck,
  ruleFields,
}: {
  ruleCheck: RuleCheck | null;
  einvoiceCheck: InvoiceEInvoiceCheck | null;
  ruleFields: Record<string, FactField[]>;
}) {
  const results = ruleCheck?.results ?? [];
  if (results.length === 0 && !einvoiceCheck) return null;
  const rows = mergeCheckRows(
    results.map((r) => ({ ...r, fields: ruleFields[r.key] ?? [] })),
    einvoiceCheck?.failed ?? [],
  );
  return (
    <div data-testid="rule-check">
      <Card title={results.length > 0 ? t("invoices.rule_check_title") : t("invoices.file_check_title")}>
        {rows.length > 0 && (
          <ul className="divide-y divide-gray-100 text-[13px]">
            {rows.map((r) => (
              <li key={r.key ?? r.ruleIds[0]} className="px-5 py-3" data-testid={r.key ? `rule-check-${r.key}` : `einvoice-row-${r.ruleIds[0]}`}>
                <span className="font-medium">{r.label}</span> <span className="text-gray-500">({levelWord(r.level)})</span>
                {r.sources.map((s) => (
                  <span key={s} className="ml-2 rounded bg-gray-100 px-1.5 py-0.5 text-xs text-gray-600">
                    {t(s === "RULE_SET" ? "invoices.source_rule_set" : "invoices.source_file_check")}
                  </span>
                ))}
                {r.ruleIds.length > 0 && <span className="text-gray-500"> {t("invoices.file_check_rules")}{r.ruleIds.join(", ")}</span>}
                {r.lines && r.lines.length > 0 && <span className="text-gray-500"> {t("invoices.rule_check_lines")}{r.lines.join(", ")}</span>}
              </li>
            ))}
          </ul>
        )}
        {einvoiceCheck && (
          <div data-testid="einvoice-check" className="px-5 py-3 text-xs text-gray-500 border-t border-gray-100">
            <p data-testid="einvoice-source">
              {t("invoices.file_check_source", {
                file: einvoiceCheck.source.filename,
                by: einvoiceCheck.source.uploadedBy ?? t("invoices.file_check_unknown_uploader"),
                at: formatDateValue(einvoiceCheck.source.uploadedAt),
              })}
            </p>
            <p>
              {t("invoices.file_check_counts", { rules: einvoiceCheck.rulesRun, release: einvoiceCheck.artefact, failed: einvoiceCheck.failed.length })}
            </p>
            <p>{t("invoices.file_check_no_block")}</p>
          </div>
        )}
        {results.length > 0 && (
          <div className="px-5 py-3 text-xs text-gray-500 border-t border-gray-100">
            {ruleCheck?.blocked && <p className="mb-1 font-medium text-gray-700">{t("invoices.rule_check_blocked")}</p>}
            <p>{t("invoice_rules.disclaimer")}</p>
          </div>
        )}
      </Card>
    </div>
  );
}
