import type { Rule, RuleLevel } from "@/domain/invoice-rules/model";

const RANK: Record<RuleLevel, number> = { OFF: 0, WARN: 1, BLOCK: 2 };

/** Keys of rules a newer shipped template adds, changes, or raises to a higher level for an active set. */
export function newKeys(set: { rules: Rule[]; diff: { missing: string[] } }, tpl: { rules: Rule[] }): string[] {
  return [
    ...set.diff.missing,
    ...tpl.rules
      .filter((r) => {
        const mine = set.rules.find((m) => m.key === r.key);
        return mine && (JSON.stringify(mine.check) !== JSON.stringify(r.check) || RANK[r.level] > RANK[mine.level]);
      })
      .map((r) => r.key),
  ];
}
