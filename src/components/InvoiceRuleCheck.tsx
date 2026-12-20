import { Card } from "@/components/ui";
import type { RuleCheck } from "@/lib/services/invoice-rules-check";
import { t } from "@/lib/i18n";

/** Rule labels come from the rule list an ADMIN owns: always rendered as text. */
export function InvoiceRuleCheck({ ruleCheck }: { ruleCheck: RuleCheck | null }) {
  if (!ruleCheck || ruleCheck.results.length === 0) return null;
  return (
    <div data-testid="rule-check">
      <Card title={t("invoices.rule_check_title")}>
        <ul className="divide-y divide-gray-100 text-[13px]">
          {ruleCheck.results.map((r) => (
            <li key={r.key} className="px-5 py-3" data-testid={`rule-check-${r.key}`}>
              <span className="font-medium">{r.label}</span> <span className="text-gray-500">({t(`invoice_rules.level.${r.level}`)})</span>
              {r.lines && r.lines.length > 0 && <span className="text-gray-500"> {t("invoices.rule_check_lines")}{r.lines.join(", ")}</span>}
            </li>
          ))}
        </ul>
        <div className="px-5 py-3 text-xs text-gray-500 border-t border-gray-100">
          {ruleCheck.blocked && <p className="mb-1 font-medium text-gray-700">{t("invoices.rule_check_blocked")}</p>}
          <p>{t("invoice_rules.disclaimer")}</p>
        </div>
      </Card>
    </div>
  );
}
