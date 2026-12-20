import { t } from "@/lib/i18n";
import { FACT_FIELDS, type FactField, type Rule } from "@/domain/invoice-rules/model";

/** Every string below is rendered as text. */
export function RuleReads({ fields }: { fields: FactField[] }) {
  return (
    <div className="text-xs text-gray-500">
      {t("invoice_rules.rule.reads")}: {fields.map((f) => t(`invoice_rules.field.${f}`)).join(", ")}
    </div>
  );
}

export function RuleSource({ source }: { source: Rule["source"] }) {
  return (
    <details className="text-xs text-gray-600">
      <summary className="cursor-pointer">
        {t("invoice_rules.rule.source")}: {t(`invoice_rules.source.${source.kind}`)}
      </summary>
      <p>
        {t("invoice_rules.rule.cite")}: {source.cite ?? t("invoice_rules.rule.no_source")}
      </p>
      {source.quote && (
        <p>
          {t("invoice_rules.rule.quote")}: {source.quote}
        </p>
      )}
    </details>
  );
}

/** Why a level is not offered, or null when BLOCK is allowed. */
export function levelReason(rule: Rule): string | null {
  const unheld = rule.check.fields.filter((f) => !FACT_FIELDS[f].held);
  if (unheld.length) return t("invoice_rules.rule.why_not_held", { fields: unheld.map((f) => t(`invoice_rules.field.${f}`)).join(", ") });
  const fixed = rule.check.fields.filter((f) => !FACT_FIELDS[f].fixable);
  if (fixed.length) return t("invoice_rules.rule.why_not_fixable", { fields: fixed.map((f) => t(`invoice_rules.field.${f}`)).join(", ") });
  return null;
}
