import { t } from "@/lib/i18n";
import type { Rule } from "@/domain/invoice-rules/model";
import { RuleReads, RuleSource } from "./RuleParts";
import { paramsText } from "./params";

export function ReadOnlyRule({ rule }: { rule: Rule }) {
  const params = paramsText(rule.params);
  return (
    <li data-testid={`rule-${rule.key}`} className="px-5 py-3 border-b border-gray-100 space-y-1">
      <div className="text-[13px] font-medium">{rule.label}</div>
      <div className="text-xs text-gray-500">
        {t("invoice_rules.rule.level")}: {t(`invoice_rules.level.${rule.level}`)}
        {params && ` | ${t("invoice_rules.rule.params")}: ${params}`}
      </div>
      <RuleReads fields={rule.check.fields} />
      <RuleSource source={rule.source} />
    </li>
  );
}
