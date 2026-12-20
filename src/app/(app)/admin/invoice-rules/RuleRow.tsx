"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { t } from "@/lib/i18n";
import { BTN_PRIMARY, BTN_SECONDARY, ErrorNote, INPUT } from "@/components/ui";
import type { Rule, RuleLevel } from "@/domain/invoice-rules/model";
import { RuleReads, RuleSource, levelReason } from "./RuleParts";
import { call, isStale } from "./call";
import { fromForm, paramNames, paramsText, toForm, type Form, type ParamName } from "./params";

const LEVELS: RuleLevel[] = ["OFF", "WARN", "BLOCK"];
const base = "/api/v1/invoice-rules/active/rules";

interface Props {
  rule: Rule;
  maxLevel: RuleLevel;
  version: number;
  /** The template's value for each member that differs, or null when the rule matches the template. */
  template: Partial<Pick<Rule, "level" | "params" | "label">> | null;
}

export function RuleRow({ rule, maxLevel, version, template }: Props) {
  const router = useRouter();
  const initial = toForm(rule.params);
  const [label, setLabel] = useState(rule.label);
  const [level, setLevel] = useState<RuleLevel>(rule.level);
  const [form, setForm] = useState<Form>(initial);
  const [error, setError] = useState<string | null>(null);
  // The row keeps its error across a refresh; local edits reset when the set version changes.
  const [seen, setSeen] = useState(version);
  if (seen !== version) {
    setSeen(version);
    setLabel(rule.label);
    setLevel(rule.level);
    setForm(initial);
  }
  const reason = levelReason(rule);
  const path = `${base}/${encodeURIComponent(rule.key)}`;

  async function run(r: Promise<Awaited<ReturnType<typeof call>>>) {
    const result = await r;
    if (result.ok) setError(null);
    else setError(isStale(result) ? t("invoice_rules.err.stale") : result.message);
    router.refresh();
  }

  async function save() {
    const edit: Record<string, unknown> = { version };
    if (label !== rule.label) edit.label = label;
    if (level !== rule.level) edit.level = level;
    if (JSON.stringify(form) !== JSON.stringify(initial)) {
      const parsed = fromForm(rule.check.kind, form);
      if (!parsed.ok) return setError(t(parsed.error));
      edit.params = parsed.params;
    }
    if (Object.keys(edit).length === 1) return;
    await run(call("PATCH", path, edit));
  }

  async function reset() {
    if (!confirm(t("invoice_rules.rule.reset_confirm"))) return;
    await run(call("POST", `${path}/reset`, { version }));
  }

  const setParam = (n: ParamName, v: string) => setForm({ ...form, [n]: v });

  return (
    <li data-testid={`rule-${rule.key}`} className="px-5 py-3 border-b border-gray-100 space-y-2">
      <label className="block text-xs text-gray-500">
        {t("invoice_rules.rule.label")}
        <input className={INPUT} value={label} maxLength={200} onChange={(e) => setLabel(e.target.value)} />
      </label>
      <RuleReads fields={rule.check.fields} />
      <RuleSource source={rule.source} />
      <div className="flex flex-wrap items-center gap-3">
        <label className="text-xs text-gray-500">
          {t("invoice_rules.rule.level")}
          <select className={INPUT} value={level} onChange={(e) => setLevel(e.target.value as RuleLevel)}>
            {LEVELS.map((l) => (
              <option key={l} value={l} disabled={LEVELS.indexOf(l) > LEVELS.indexOf(maxLevel)}>
                {t(`invoice_rules.level.${l}`)}
              </option>
            ))}
          </select>
        </label>
        {reason && <span className="text-xs text-gray-500">{reason}</span>}
      </div>
      <div className="flex flex-wrap gap-3">
        {paramNames(rule.check.kind).map((n) => (
          <label key={n} className="text-xs text-gray-500">
            {t(`invoice_rules.param.${n}`)}
            <input className={INPUT} value={form[n]} onChange={(e) => setParam(n, e.target.value)} />
          </label>
        ))}
      </div>
      {template && (
        <p className="text-xs text-amber-700">
          {t("invoice_rules.rule.changed")}.{" "}
          {t("invoice_rules.rule.template_value", {
            value: [
              template.label !== undefined && template.label,
              template.level !== undefined && t(`invoice_rules.level.${template.level}`),
              template.params !== undefined && (paramsText(template.params) || t("invoice_rules.rule.none")),
            ]
              .filter(Boolean)
              .join(" | "),
          })}
        </p>
      )}
      <div className="flex items-center gap-2">
        <button type="button" className={BTN_PRIMARY} onClick={save}>
          {t("invoice_rules.rule.save")}
        </button>
        {template && (
          <button type="button" className={BTN_SECONDARY} onClick={reset}>
            {t("invoice_rules.rule.reset")}
          </button>
        )}
      </div>
      <ErrorNote message={error} />
    </li>
  );
}
