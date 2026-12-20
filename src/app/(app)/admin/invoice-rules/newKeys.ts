import type { Rule } from "@/domain/invoice-rules/model";

/** Keys of rules a newer shipped template adds or changes for an active set. */
export function newKeys(set: { rules: Rule[]; diff: { missing: string[] } }, tpl: { rules: Rule[] }): string[] {
  return [
    ...set.diff.missing,
    ...tpl.rules
      .filter((r) => {
        const mine = set.rules.find((m) => m.key === r.key);
        return mine && JSON.stringify(mine.check) !== JSON.stringify(r.check);
      })
      .map((r) => r.key),
  ];
}
