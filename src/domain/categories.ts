export const UNCATEGORISED_KEY = "Uncategorised";

export interface CategoryNode {
  id: string;
  name: string;
  parentId: string | null;
  archived: boolean;
}

/** Two levels at most: a parent must be a live top-level node, and a node that
 *  already has children cannot move below another one. `nodeId` is null for a
 *  node that does not exist yet. */
export function assertValidParent(nodes: CategoryNode[], nodeId: string | null, parentId: string | null): void {
  if (parentId === null) return;
  if (parentId === nodeId) throw new Error("A category cannot be its own parent");
  const parent = nodes.find((n) => n.id === parentId);
  if (!parent) throw new Error("Parent category not found");
  if (parent.archived) throw new Error("Parent category is archived");
  if (parent.parentId !== null) throw new Error("Categories nest at most two levels");
  if (nodeId !== null && nodes.some((n) => n.parentId === nodeId)) {
    throw new Error("A category that has children cannot become a child");
  }
}

export function assertArchivable(nodes: CategoryNode[], nodeId: string): void {
  if (nodes.some((n) => n.parentId === nodeId && !n.archived)) {
    throw new Error("Archive the active subcategories first");
  }
}
