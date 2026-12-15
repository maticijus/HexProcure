import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ApiClient } from "../api.js";
import type { Named } from "../lookup.js";
import { type MissingField, resolveField } from "./resolve.js";
import { ok, registerRead } from "./shared.js";

interface Category extends Named {
  parentId: string | null;
}

/** "Parent > Child" for each category; the tree has two levels, the loop guard is only for bad data. */
function pathOf(c: Category, byId: Map<string, Category>): string {
  const names = [c.name];
  for (let at = c, i = 0; at.parentId && byId.has(at.parentId) && i < 5; i++) {
    at = byId.get(at.parentId)!;
    names.unshift(at.name);
  }
  return names.join(" > ");
}

export function registerCategoryTools(server: McpServer, client: ApiClient) {
  registerRead(
    server,
    "list_categories",
    "List the spend categories (a two-level tree: name, code, parentId, and a path written Parent > Child). Use the exact name or id as `category` on a draft_requisition line. Needs categories:read.",
    {},
    async () => {
      const { categories } = (await client.get("/categories")) as { categories: Category[] };
      const byId = new Map(categories.map((c) => [c.id, c]));
      return ok({ categories: categories.map((c) => ({ ...c, path: pathOf(c, byId) })) });
    },
  );
}

async function loadTree(client: ApiClient) {
  const tree = ((await client.get("/categories")) as { categories: Category[] }).categories;
  return { tree, byId: new Map(tree.map((c) => [c.id, c])) };
}

function resolveIn(field: string, input: string, tree: Category[], byId: Map<string, Category>) {
  const r = resolveField(field, "category", input, tree);
  if (r.item) return { id: r.item.id };
  return { missing: { ...r.missing!, candidates: r.missing!.candidates?.map((c) => ({ ...c, path: pathOf(byId.get(c.id)!, byId) })) } as MissingField };
}

/** One optional category, by exact id or exact name; the tree is fetched only when one is given. */
export async function resolveCategory(client: ApiClient, field: string, input: string | undefined): Promise<{ id?: string; missing?: MissingField }> {
  if (input === undefined) return {};
  const { tree, byId } = await loadTree(client);
  return resolveIn(field, input, tree, byId);
}

/** Resolves each line's optional `category` by exact id or exact name; fetches the tree only when a line asks. */
export async function resolveLineCategories(client: ApiClient, lines: { category?: string }[]) {
  const ids = new Map<number, string>();
  const missing: MissingField[] = [];
  if (!lines.some((l) => l.category !== undefined)) return { ids, missing };
  const { tree, byId } = await loadTree(client);
  lines.forEach((l, i) => {
    if (l.category === undefined) return;
    const r = resolveIn(`lines[${i}].category`, l.category, tree, byId);
    if (r.id) ids.set(i, r.id);
    else missing.push(r.missing!);
  });
  return { ids, missing };
}
