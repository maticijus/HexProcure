import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { DomainError } from "@/lib/services/p2p";
import { BILLING_NET } from "@/lib/services/reads";
import { CREDIT_SIGN } from "@/lib/services/p2p/shared";
import { UNCATEGORISED_KEY } from "@/domain/categories";

export type AnalyticsGroupBy = "supplier" | "costCenter" | "month" | "category";
export type CategoryLevel = "top" | "leaf";

export interface SpendRow {
  key: string;
  currency: string;
  totalMinor: number;
  documentCount: number;
  /** Only for groupBy=category; null is the Uncategorised bucket. */
  categoryId?: string | null;
  parentId?: string | null;
}

function groupExpression(groupBy: Exclude<AnalyticsGroupBy, "category">): string {
  switch (groupBy) {
    case "supplier":
      return "s.name";
    case "costCenter":
      return "cc.name";
    case "month":
      return "to_char(i.created_at, 'YYYY-MM')";
    default:
      throw new DomainError("VALIDATION", "groupBy must be supplier, costCenter, category, or month");
  }
}

function assertDate(label: string, value: string | undefined): void {
  if (value === undefined) return;
  const parsed = new Date(`${value}T00:00:00Z`);
  const valid =
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value;
  if (!valid) throw new DomainError("VALIDATION", `${label} must be a valid YYYY-MM-DD date`);
}

function dateConditions(from?: string, to?: string) {
  return {
    fromCond: from ? sql`AND i.created_at >= (${from} || ' 00:00:00')::timestamptz` : sql``,
    toCond: to ? sql`AND i.created_at <= (${to} || ' 23:59:59')::timestamptz` : sql``,
  };
}

// Only the allowlisted group expression is raw SQL; dates are bound parameters.
function buildQuery(groupBy: Exclude<AnalyticsGroupBy, "category">, from?: string, to?: string) {
  const expr = sql.raw(groupExpression(groupBy));
  const { fromCond, toCond } = dateConditions(from, to);
  return sql`
    SELECT ${expr} AS key,
           i.currency AS currency,
           ${AMOUNT} AS total_minor,
           ${INVOICES_COUNTED} AS document_count
    FROM invoices i
    LEFT JOIN suppliers s ON s.id = i.supplier_id
    LEFT JOIN purchase_orders po ON po.id = i.purchase_order_id
    LEFT JOIN invoice_lines il ON il.invoice_id = i.id
    LEFT JOIN po_lines pl ON pl.id = il.po_line_id
    LEFT JOIN cost_centers cc ON cc.id = COALESCE(il.cost_center_id, po.cost_center_id)
    WHERE i.status = 'APPROVED' ${fromCond} ${toCond}
    GROUP BY ${expr}, i.currency
    ORDER BY total_minor DESC
  `;
}

/** Signed billing net (amount_minor counts on SERVICE lines only): the same rule as reads and the approve payload. Needs il and pl in scope. */
const AMOUNT = sql`COALESCE(SUM(${CREDIT_SIGN} * ${BILLING_NET}), 0)::bigint`;
/** A credit note lowers a total; it is not a document of spend. */
const INVOICES_COUNTED = sql`(COUNT(DISTINCT i.id) FILTER (WHERE i.kind = 'INVOICE'))::int`;

/** bigint sums arrive as strings; never round a total that Number cannot hold. */
export function toSafeMinor(value: string | number): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new Error(`Spend total too large to report: ${value}`);
  return n;
}

/** Spend per category, rolled up in SQL so a shared invoice counts once per row. */
async function spendByCategory(level: CategoryLevel, from?: string, to?: string): Promise<SpendRow[]> {
  const { fromCond, toCond } = dateConditions(from, to);
  const top = level === "top";
  const id = top ? sql`COALESCE(p.id, c.id)` : sql`c.id`;
  const key = top ? sql`COALESCE(p.name, c.name)` : sql`CASE WHEN p.name IS NULL THEN c.name ELSE p.name || ' / ' || c.name END`;
  const parent = top ? sql`NULL::uuid` : sql`p.id`;
  const rows = (
    await db.execute(sql`
      SELECT ${id} AS category_id, ${key} AS key, ${parent} AS parent_id,
             i.currency AS currency,
             ${AMOUNT} AS total_minor,
             ${INVOICES_COUNTED} AS document_count
      FROM invoices i
      LEFT JOIN invoice_lines il ON il.invoice_id = i.id
      LEFT JOIN po_lines pl ON pl.id = il.po_line_id
      LEFT JOIN categories c ON c.id = pl.category_id
      LEFT JOIN categories p ON p.id = c.parent_id
      WHERE i.status = 'APPROVED' ${fromCond} ${toCond}
      GROUP BY ${id}, ${key}, ${parent}, i.currency
    `)
  ).rows as { category_id: string | null; key: string | null; parent_id: string | null; currency: string; total_minor: string; document_count: number }[];
  return rows
    .map((r) => ({
      key: r.key ?? UNCATEGORISED_KEY,
      categoryId: r.category_id,
      parentId: r.parent_id,
      currency: r.currency,
      totalMinor: toSafeMinor(r.total_minor),
      documentCount: Number(r.document_count),
    }))
    .sort((x, y) => y.totalMinor - x.totalMinor || x.key.localeCompare(y.key));
}

export async function spendByGroup(opts: {
  groupBy: AnalyticsGroupBy;
  level?: CategoryLevel;
  from?: string;
  to?: string;
}): Promise<SpendRow[]> {
  assertDate("from", opts.from);
  assertDate("to", opts.to);
  if (opts.groupBy === "category") return spendByCategory(opts.level ?? "top", opts.from, opts.to);
  const result = await db.execute(buildQuery(opts.groupBy, opts.from, opts.to));
  return (result.rows as { key: string | null; currency: string; total_minor: string; document_count: number }[])
    .filter((r) => r.key !== null)
    .map((r) => ({
      key: r.key as string,
      currency: r.currency,
      totalMinor: toSafeMinor(r.total_minor),
      documentCount: Number(r.document_count),
    }));
}

export interface CurrencyTotal {
  currency: string;
  totalMinor: number;
  invoiceCount: number;
}

export interface AnalyticsSummary {
  totals: CurrencyTotal[];
  topSuppliers: { key: string; currency: string; totalMinor: number }[];
}

export async function analyticsSummary(): Promise<AnalyticsSummary> {
  const totals = (
    await db.execute(sql`
      SELECT i.currency AS currency,
             ${AMOUNT} AS total_minor,
             ${INVOICES_COUNTED} AS invoice_count
      FROM invoices i
      LEFT JOIN invoice_lines il ON il.invoice_id = i.id
      LEFT JOIN po_lines pl ON pl.id = il.po_line_id
      WHERE i.status = 'APPROVED'
      GROUP BY i.currency
      ORDER BY i.currency
    `)
  ).rows as { currency: string; total_minor: string; invoice_count: number }[];

  const bySupplier = await spendByGroup({ groupBy: "supplier" });
  const topSuppliers = totals.flatMap((t) => {
    const top = bySupplier.find((r) => r.currency === t.currency);
    return top ? [{ key: top.key, currency: top.currency, totalMinor: top.totalMinor }] : [];
  });

  return {
    totals: totals.map((t) => ({
      currency: t.currency,
      totalMinor: toSafeMinor(t.total_minor),
      invoiceCount: Number(t.invoice_count),
    })),
    topSuppliers,
  };
}

export interface MonthlyBudgetOverview {
  totals: { currency: string; budget_minor: string; reserved_minor: string }[];
  featured: { cc: string; currency: string } | undefined;
}

/** Active budgets of one month: totals per currency plus one cost center to feature. */
export async function monthlyBudgetOverview(month: string): Promise<MonthlyBudgetOverview> {
  const totals = (await db.execute(sql`
    SELECT b.currency,
           SUM(b.budgeted_minor) AS budget_minor,
           COALESCE(SUM((SELECT SUM(br.amount_minor) FROM budget_reservations br WHERE br.budget_id = b.id)), 0) AS reserved_minor
    FROM budgets b
    WHERE b.year_month = ${month} AND b.archived_at IS NULL
    GROUP BY b.currency
    ORDER BY b.currency
  `)).rows as MonthlyBudgetOverview["totals"];
  const [featured] = (await db.execute(sql`
    SELECT cc.name AS cc, b.currency
    FROM budgets b JOIN cost_centers cc ON cc.id = b.cost_center_id
    WHERE b.year_month = ${month} AND b.archived_at IS NULL
    ORDER BY b.currency, cc.name
    LIMIT 1
  `)).rows as { cc: string; currency: string }[];
  return { totals, featured };
}
