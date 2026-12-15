import { cleanText } from "./api.js";

export interface Named {
  id: string;
  name: string;
}

export type Resolution =
  | { status: "resolved"; item: Named }
  | { status: "missing" }
  | { status: "unresolved"; candidates: Named[] };

const MAX_CANDIDATES = 10;
const MAX_NAME = 80;

/** Names are other people's text: one line, no control characters, capped. */
const safe = (item: Named): Named => ({ id: item.id, name: cleanText(item.name, MAX_NAME) });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const firstOptions = (options: readonly Named[]) =>
  [...options].sort((a, b) => a.name.localeCompare(b.name)).slice(0, MAX_CANDIDATES).map(safe);

/** Exact id, then case-insensitive exact name. Anything looser is only ever a candidate:
 *  an order is placed on a match the agent or its human confirmed, never on a guess. */
export function resolveNamed(input: string | undefined, options: readonly Named[]): Resolution {
  const text = input?.trim().toLowerCase();
  if (!text) return { status: "missing" };
  const exact = options.filter((o) => (UUID.test(text) ? o.id.toLowerCase() === text : o.name.trim().toLowerCase() === text));
  if (exact.length === 1) return { status: "resolved", item: safe(exact[0]) };
  if (exact.length > 1) return { status: "unresolved", candidates: exact.slice(0, MAX_CANDIDATES).map(safe) };
  const similar = UUID.test(text) ? [] : options.filter((o) => o.name.toLowerCase().includes(text) || text.includes(o.name.toLowerCase()));
  return { status: "unresolved", candidates: similar.length > 0 ? similar.slice(0, MAX_CANDIDATES).map(safe) : firstOptions(options) };
}

export function normaliseDescription(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export interface PastOrder {
  id: string;
  currency: string;
  createdAt: string;
  lines: { description: string; unitPriceMinor: number }[];
}

/** Newest first in, newest match out. Same currency and same normalised description only. */
export function findLastPrice(description: string, currency: string, orders: readonly PastOrder[]) {
  const wanted = normaliseDescription(description);
  if (!wanted) return null;
  for (const order of orders) {
    if (order.currency !== currency) continue;
    const line = order.lines.find((l) => normaliseDescription(l.description) === wanted);
    if (line) {
      return {
        unitPriceMinor: line.unitPriceMinor,
        currency,
        source: { purchaseOrderId: order.id, orderedAt: order.createdAt, description: line.description },
      };
    }
  }
  return null;
}
