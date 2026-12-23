import type { En16931Result } from "@/domain/en16931/result";
import { currentLocaleName, t } from "@/lib/i18n";

/** The rule check of the file. Every value is text: React escapes it, nothing here is markup. */
export function EInvoiceValidation({ validation }: { validation: En16931Result }) {
  const { structure } = validation;
  return (
    <section data-testid="einvoice-validation" className="space-y-2 rounded-xl bg-white p-6 text-[13px] shadow-sm border border-gray-100">
      <h2 className="font-semibold">{t("invoices.einvoice_validation_title")}</h2>
      <p>
        {t("invoices.einvoice_validation_summary", {
          rules: validation.rulesRun,
          release: validation.artefact,
          failed: validation.failed.length,
        })}
      </p>
      {validation.failed.length > 0 && currentLocaleName() !== "en" && (
        <p data-testid="rule-texts-english" className="text-xs text-gray-500">{t("invoices.rule_texts_english")}</p>
      )}
      {validation.failed.length > 0 && (
        <ul className="space-y-1">
          {validation.failed.map((rule) => (
            <li key={rule.id} className="rounded-lg bg-amber-50 text-amber-800 px-3 py-2">
              <span>{t("invoices.einvoice_validation_failed", { id: rule.id, level: rule.level, sentence: rule.sentence })}</span>{" "}
              <span>{t("invoices.einvoice_validation_count", { count: rule.count })}</span>
              {rule.lines && rule.lines.length > 0 && (
                <>
                  {" "}
                  <span>{t("invoices.einvoice_validation_lines", { lines: rule.lines.join(", ") })}</span>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {(structure.foreignNamespaceElements > 0 || structure.unreadElements > 0) && (
        <p>
          {t("invoices.einvoice_validation_structure", {
            foreign: structure.foreignNamespaceElements,
            unread: structure.unreadElements,
          })}
        </p>
      )}
      <p className="font-medium">{t("invoices.einvoice_validation_not_blocking")}</p>
    </section>
  );
}
