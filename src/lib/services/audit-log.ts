import { and, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db";
import { auditEvents, quotes, suppliers, users } from "@/lib/db/schema";
import { isUuid } from "@/lib/ids";
import { DomainError } from "./p2p/shared";

export const AUDIT_DEFAULT_LIMIT = 50;
export const AUDIT_MAX_LIMIT = 100;

export interface AuditLogQuery {
  actorUserId?: string;
  agentLabel?: string;
  tokenId?: string;
  action?: string;
  entityType?: string;
  /** YYYY-MM-DD, inclusive, UTC. */
  from?: string;
  to?: string;
  cursor?: string;
  limit: number;
}

const bad = (message: string): never => {
  throw new DomainError("VALIDATION", message);
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const isDate = (v: string) => DATE_RE.test(v) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;

export function parseAuditLogQuery(params: URLSearchParams): AuditLogQuery {
  const text = (name: string, max = 100) => {
    const v = params.get(name);
    if (v === null || v === "") return undefined;
    return v.length > max ? bad(`${name} must be at most ${max} characters`) : v;
  };
  const date = (name: string) => {
    const v = text(name);
    return v !== undefined && !isDate(v) ? bad(`${name} must look like 2026-01-31`) : v;
  };
  const uuid = (name: string) => {
    const v = text(name);
    return v !== undefined && !isUuid(v) ? bad(`${name} must be a UUID`) : v;
  };
  const rawLimit = params.get("limit");
  const limit = rawLimit === null ? AUDIT_DEFAULT_LIMIT : Number(rawLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > AUDIT_MAX_LIMIT) bad(`limit must be an integer between 1 and ${AUDIT_MAX_LIMIT}`);
  const query: AuditLogQuery = {
    actorUserId: uuid("actorUserId"),
    agentLabel: text("agentLabel"),
    tokenId: uuid("tokenId"),
    action: text("action"),
    entityType: text("entityType"),
    from: date("from"),
    to: date("to"),
    cursor: text("cursor", 200),
    limit,
  };
  decodeCursor(query.cursor);
  return query;
}

/** The cursor carries the row's timestamp as Postgres text, so microseconds survive. */
const encodeCursor = (createdAt: string, id: string) => Buffer.from(JSON.stringify([createdAt, id])).toString("base64url");

/** A timestamptz as Postgres prints it, which is what encodeCursor writes: 2026-01-31 23:59:59.123456+05:30.
 *  Only values the cast takes may pass, or the query answers 500 and logs the caller's text. */
const CURSOR_TS = /^(?!0000)(\d{4}-\d{2}-\d{2}) (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?[+-](?:0\d|1[0-5])(?::[0-5]\d){0,2}$/;

function decodeCursor(cursor: string | undefined): [string, string] | null {
  if (!cursor) return null;
  try {
    const [ts, id] = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as [string, string];
    const date = typeof ts === "string" ? CURSOR_TS.exec(ts)?.[1] : undefined;
    // isDate throws for a month such as 13; the catch below answers that too
    if (date && isDate(date) && typeof id === "string" && isUuid(id)) return [ts, id];
  } catch {
    // falls through to the error below
  }
  return bad("cursor is not valid");
}

const SECRET_KEY = /secret|token|password|hash|key/i;
const MAX_DETAIL_KEYS = 8;

const MAX_DETAIL_CHARS = 120;
const idKey = (key: string, value: unknown): value is string => key.endsWith("Id") && typeof value === "string" && isUuid(value);

const isEmpty = (v: unknown) => v === null || v === undefined || v === false;

/** Plain text for a payload value. Objects and lists read as "key: value" pairs (raw keys); ids, empty and false values are left out. */
function plain(value: unknown): string {
  if (Array.isArray(value)) return value.map(plain).filter(Boolean).join(", ");
  if (value !== null && typeof value === "object") {
    return Object.entries(value)
      .filter(([k, v]) => !idKey(k, v) && !isEmpty(v))
      .map(([k, v]) => `${k}: ${plain(v)}`)
      .join(", ");
  }
  return String(value);
}

/** Cut at a separator so no word is split. */
function shorten(text: string): string {
  if (text.length <= MAX_DETAIL_CHARS) return text;
  const head = text.slice(0, MAX_DETAIL_CHARS);
  const cut = Math.max(head.lastIndexOf(", "), head.lastIndexOf(" "));
  return `${(cut > MAX_DETAIL_CHARS / 3 ? head.slice(0, cut) : head).replace(/[,\s]+$/, "")}…`;
}

/** Drops anything secret-looking, empty or false; shows an id key as the name it points to (or leaves it out); writes the rest as short plain text.
 *  Keys stay raw: the API is never translated or renamed. The page labels them (see audit-detail-display). */
export function publicDetail(payload: Record<string, unknown> | null, names: Map<string, string> = new Map()): Record<string, string> {
  if (!payload) return {};
  return Object.fromEntries(
    Object.entries(payload)
      .filter(([key, value]) => !SECRET_KEY.test(key) && !isEmpty(value))
      .flatMap(([key, value]): [string, string][] => {
        if (idKey(key, value)) return names.has(value) ? [[key, names.get(value)!]] : [];
        return [[key, shorten(plain(value))]];
      })
      .slice(0, MAX_DETAIL_KEYS),
  );
}

async function nameIds(ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const [people, vendors, offers] = await Promise.all([
    db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids)),
    db.select({ id: suppliers.id, name: suppliers.name }).from(suppliers).where(inArray(suppliers.id, ids)),
    db.select({ id: quotes.id, name: suppliers.name }).from(quotes).innerJoin(suppliers, eq(suppliers.id, quotes.supplierId)).where(inArray(quotes.id, ids)),
  ]);
  return new Map([...people, ...vendors, ...offers].map((r) => [r.id, r.name]));
}

function filters(q: AuditLogQuery): SQL[] {
  const cursor = decodeCursor(q.cursor);
  const conds: (SQL | undefined)[] = [
    q.actorUserId ? eq(auditEvents.actorUserId, q.actorUserId) : undefined,
    q.agentLabel ? sql`${auditEvents.payload}->'token'->>'label' = ${q.agentLabel}` : undefined,
    q.tokenId ? sql`${auditEvents.payload}->'token'->>'id' = ${q.tokenId}` : undefined,
    q.action ? eq(auditEvents.action, q.action) : undefined,
    q.entityType ? eq(auditEvents.entityType, q.entityType) : undefined,
    q.from ? sql`${auditEvents.createdAt} >= ${q.from}::date` : undefined,
    q.to ? sql`${auditEvents.createdAt} < (${q.to}::date + 1)` : undefined,
    cursor ? sql`(${auditEvents.createdAt}, ${auditEvents.id}) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : undefined,
  ];
  return conds.filter((c): c is SQL => c !== undefined);
}

export async function listAuditLog(q: AuditLogQuery) {
  const rows = await db
    .select({
      id: auditEvents.id,
      createdAt: auditEvents.createdAt,
      cursorTs: sql<string>`${auditEvents.createdAt}::text`,
      entityType: auditEvents.entityType,
      entityId: auditEvents.entityId,
      action: auditEvents.action,
      actorUserId: auditEvents.actorUserId,
      actor: users.name,
      payload: auditEvents.payload,
      // The currency of the record a row is about, for payloads written without one. Null when not cheap to resolve.
      entityCurrency: sql<string | null>`CASE ${auditEvents.entityType}
        WHEN 'requisition' THEN (SELECT currency FROM requisitions WHERE id = ${auditEvents.entityId})
        WHEN 'purchase_order' THEN (SELECT currency FROM purchase_orders WHERE id = ${auditEvents.entityId})
        WHEN 'rfq' THEN (SELECT currency FROM rfqs WHERE id = ${auditEvents.entityId}) END`,
    })
    .from(auditEvents)
    .leftJoin(users, eq(users.id, auditEvents.actorUserId))
    .where(and(...filters(q)))
    .orderBy(desc(auditEvents.createdAt), desc(auditEvents.id))
    .limit(q.limit + 1);
  const page = rows.slice(0, q.limit);
  const userNames = await nameIds([...new Set(page.flatMap((r) => Object.entries(r.payload ?? {}).flatMap(([k, v]) => (idKey(k, v) ? [v] : []))))]);
  const last = page[page.length - 1];
  const items = page.map((r) => {
    const token = r.payload?.token as { kind?: string; label?: string | null } | undefined;
    return {
      id: r.id,
      createdAt: r.createdAt,
      entityType: r.entityType,
      entityId: r.entityId,
      action: r.action,
      actorUserId: r.actorUserId,
      actor: r.actor,
      via: token ? { kind: token.kind ?? "user", label: token.label ?? null } : null,
      currency: r.entityCurrency,
      detail: publicDetail(r.payload, userNames),
    };
  });
  return { items, nextCursor: rows.length > q.limit && last ? encodeCursor(last.cursorTs, last.id) : null };
}
