import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { apiTokens, categories, costCenters, quoteLines, quotes, rfqLines, rfqSuppliers, rfqs, rfqStatus, suppliers, users } from "@/lib/db/schema";
import { compareQuotes, type QuotePrices } from "@/domain/sourcing";
import { DomainError } from "@/lib/services/p2p/shared";

export const rfqStatuses = rfqStatus.enumValues;

export interface RfqListQuery {
  status?: (typeof rfqStatuses)[number];
  categoryId?: string;
  /** Only DRAFT, SENT and CLOSED RFQs: nothing awarded or cancelled. */
  openOnly?: boolean;
  limit: number;
  offset: number;
}

export async function listRfqs(q: RfqListQuery) {
  return db
    .select({
      id: rfqs.id,
      number: rfqs.number,
      title: rfqs.title,
      status: rfqs.status,
      currency: rfqs.currency,
      dueDate: rfqs.dueDate,
      createdAt: rfqs.createdAt,
      createdBy: rfqs.createdBy,
      categoryId: rfqs.categoryId,
      supplierCount: sql<number>`(SELECT count(*)::int FROM rfq_suppliers rs WHERE rs.rfq_id = "rfqs"."id")`,
      quoteCount: sql<number>`(SELECT count(*)::int FROM quotes qt WHERE qt.rfq_id = "rfqs"."id" AND qt.status = 'RECEIVED')`,
    })
    .from(rfqs)
    .where(and(
      q.status ? eq(rfqs.status, q.status) : undefined, q.categoryId ? eq(rfqs.categoryId, q.categoryId) : undefined,
      q.openOnly ? inArray(rfqs.status, ["DRAFT", "SENT", "CLOSED"]) : undefined))
    .orderBy(desc(rfqs.createdAt), asc(rfqs.id))
    .limit(q.limit)
    .offset(q.offset);
}

/** The agent label for each quote whose latest entry came through an API token, from the audit trail. */
/** Quote id to the label of the token that entered it; quotes a person entered are absent. */
export async function agentEnteredQuotes(rfqId: string): Promise<Map<string, string>> {
  const rows = await db
    .select({ id: quotes.id, label: apiTokens.agentLabel, token: apiTokens.id })
    .from(quotes)
    .innerJoin(apiTokens, eq(apiTokens.id, quotes.enteredByTokenId))
    .where(eq(quotes.rfqId, rfqId));
  return new Map(rows.map((r) => [r.id, r.label ?? r.token.slice(0, 8)]));
}

async function loadQuotes(rfqId: string) {
  const rows = await db
    .select({ quote: quotes, supplier: suppliers.name })
    .from(quotes)
    .innerJoin(suppliers, eq(suppliers.id, quotes.supplierId))
    .where(eq(quotes.rfqId, rfqId))
    .orderBy(asc(suppliers.name));
  const priced = rows.length
    ? await db.select().from(quoteLines).where(inArray(quoteLines.quoteId, rows.map((r) => r.quote.id)))
    : [];
  const agentBy = await agentEnteredQuotes(rfqId);
  return rows.map(({ quote, supplier }) => {
    const prices: QuotePrices = {};
    for (const p of priced) if (p.quoteId === quote.id) prices[p.rfqLineId] = p.unitPriceMinor;
    return { ...quote, supplier, prices, enteredByAgent: agentBy.get(quote.id) ?? null };
  });
}

export async function getRfq(id: string) {
  const [row] = await db
    .select({ rfq: rfqs, createdByName: users.name, costCenter: costCenters.name, category: categories.name })
    .from(rfqs)
    .innerJoin(users, eq(users.id, rfqs.createdBy))
    .leftJoin(costCenters, eq(costCenters.id, rfqs.costCenterId))
    .leftJoin(categories, eq(categories.id, rfqs.categoryId))
    .where(eq(rfqs.id, id));
  if (!row) throw new DomainError("NOT_FOUND", "RFQ not found");
  const lines = await db.select().from(rfqLines).where(eq(rfqLines.rfqId, id)).orderBy(asc(rfqLines.position));
  const invited = await db
    .select({ supplierId: suppliers.id, name: suppliers.name, email: suppliers.email, archivedAt: suppliers.archivedAt, invitedAt: rfqSuppliers.invitedAt })
    .from(rfqSuppliers)
    .innerJoin(suppliers, eq(suppliers.id, rfqSuppliers.supplierId))
    .where(eq(rfqSuppliers.rfqId, id))
    .orderBy(asc(suppliers.name));
  const quoteRows = await loadQuotes(id);
  const comparison = compareQuotes(
    lines,
    quoteRows.map((q) => ({ id: q.id, supplierId: q.supplierId, status: q.status, validUntil: q.validUntil, prices: q.prices })),
    row.rfq.currency,
    new Date().toISOString().slice(0, 10),
  );
  return { ...row.rfq, createdByName: row.createdByName, costCenter: row.costCenter, category: row.category, lines, suppliers: invited, quotes: quoteRows, comparison };
}

export type RfqDetail = Awaited<ReturnType<typeof getRfq>>;

/** RFQs and quotes a supplier took part in, for the supplier detail page. */
export async function listSupplierRfqs(supplierId: string) {
  const rows = await db
    .select({
      rfqId: rfqs.id,
      number: rfqs.number,
      title: rfqs.title,
      rfqStatus: rfqs.status,
      currency: rfqs.currency,
      quoteId: quotes.id,
      quoteStatus: quotes.status,
      awarded: sql<boolean>`COALESCE(${rfqs.awardedQuoteId} = ${quotes.id}, false)`,
      totalMinor: sql<string | null>`(
        SELECT CASE WHEN count(ql.id) = (SELECT count(*) FROM rfq_lines l WHERE l.rfq_id = "rfqs"."id")
          THEN sum(ql.unit_price_minor::bigint * l.quantity)::bigint END
        FROM quote_lines ql JOIN rfq_lines l ON l.id = ql.rfq_line_id WHERE ql.quote_id = "quotes"."id")`,
    })
    .from(rfqSuppliers)
    .innerJoin(rfqs, eq(rfqs.id, rfqSuppliers.rfqId))
    .leftJoin(quotes, sql`${quotes.rfqId} = ${rfqSuppliers.rfqId} AND ${quotes.supplierId} = ${rfqSuppliers.supplierId}`)
    .where(eq(rfqSuppliers.supplierId, supplierId))
    .orderBy(desc(rfqs.createdAt))
    .limit(50);
  return rows.map((r) => ({ ...r, totalMinor: r.totalMinor === null ? null : Number(r.totalMinor) }));
}
