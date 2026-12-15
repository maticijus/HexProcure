import { INPUT } from "@/components/ui";
import { t } from "@/lib/i18n";

export interface CategoryOption {
  id: string;
  /** Path label, "Parent / Child" for a subcategory. */
  name: string;
  parentId: string | null;
  preferredSupplierIds: string[];
}

/** One group per top-level category that has children, so a long tree stays scannable. */
export function CategorySelect({
  value,
  categories,
  onChange,
}: {
  value: string;
  categories: CategoryOption[];
  onChange: (id: string) => void;
}) {
  const tops = categories.filter((c) => c.parentId === null);
  const childrenOf = (id: string) => categories.filter((c) => c.parentId === id);
  const plain = (c: CategoryOption) => c.name.split(" / ").pop() ?? c.name;
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} className={INPUT}>
      <option value="">{t("categories.no_category_option")}</option>
      {tops.map((top) =>
        childrenOf(top.id).length === 0 ? (
          <option key={top.id} value={top.id}>{top.name}</option>
        ) : (
          <optgroup key={top.id} label={top.name}>
            <option value={top.id}>{top.name}</option>
            {childrenOf(top.id).map((c) => <option key={c.id} value={c.id}>{plain(c)}</option>)}
          </optgroup>
        ),
      )}
    </select>
  );
}
