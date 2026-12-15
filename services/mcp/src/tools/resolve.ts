import type { ApiClient } from "../api.js";
import { cleanText } from "../api.js";
import { withNotice } from "./shared.js";
import { firstOptions, type Named, resolveNamed } from "../lookup.js";

export interface MissingField {
  field: string;
  reason: string;
  candidates?: (Named & { path?: string })[];
  suggestion?: unknown;
}

export interface Options {
  suppliers: Named[];
  costCenters: Named[];
}

export const ARCHIVED_NOTE = "Archived records are never matched or offered as candidates.";

export const loadOptions = (client: ApiClient) => client.get("/meta/options") as Promise<Options>;

/** Exact id or exact name (ignoring case) or nothing: the caller creates nothing while `missing` is set. */
export function resolveField(field: string, label: string, input: string | undefined, options: Named[]): { item?: Named; missing?: MissingField } {
  const found = resolveNamed(input, options);
  if (found.status === "resolved") return { item: found.item };
  if (found.status === "missing") return { missing: { field, reason: `No ${label} given.`, candidates: firstOptions(options) } };
  const ambiguous = found.candidates.length > 1 && found.candidates.every((c) => c.name.toLowerCase() === input?.trim().toLowerCase());
  const why = ambiguous ? " (more than one name matches ignoring case)" : "";
  return { missing: { field, reason: `No exact match for "${cleanText(input ?? "", 80)}"${why}. Use one of the candidates (by id) and confirm it with the human.`, candidates: found.candidates } };
}

export function notCreated(missing: MissingField[], notes: string[], what: string, extra: Record<string, unknown> = {}) {
  const flagged = missing.some((m) => m.candidates) ? [...notes, ARCHIVED_NOTE] : notes;
  const data = { created: false, ...extra, missing_fields: missing, notes: flagged, message: `Nothing was created. Ask the human for the missing values, then call ${what} again with the same arguments.` };
  return withNotice(data);
}
