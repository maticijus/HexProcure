import { sql, type SQL } from "drizzle-orm";

/** SQL twin of analyzeContract in src/domain/contracts.ts. The domain stays the definition: a test
 *  compares both over every boundary day. Columns: id, number, supplier_id, owner_user_id, category_id, created_at,
 *  status, last_alerted_for_deadline, current_end, deadline, eff (the effective status). */
export function effectiveContracts(today: string, alertDays: number): SQL {
  const t = sql`${today}::date`;
  return sql`(
    SELECT c.id, c.number, c.supplier_id, c.owner_user_id, c.category_id, c.created_at, c.status, c.last_alerted_for_deadline,
           e.current_end, e.deadline,
           CASE
             WHEN c.status <> 'ACTIVE' THEN c.status::text
             WHEN e.current_end IS NULL THEN 'ACTIVE'
             WHEN ${t} > e.current_end THEN 'EXPIRED'
             WHEN ${t} >= e.deadline - ${alertDays}::int THEN 'EXPIRING'
             ELSE 'ACTIVE'
           END AS eff
    FROM contracts c
    CROSS JOIN LATERAL (
      SELECT (c.auto_renew AND c.end_date IS NOT NULL AND c.renewal_term_months IS NOT NULL AND c.end_date < ${t}) AS rolls
    ) r
    CROSS JOIN LATERAL (
      SELECT CASE WHEN r.rolls THEN GREATEST(0, CEIL(
        ((EXTRACT(YEAR FROM ${t}) * 12 + EXTRACT(MONTH FROM ${t})) - (EXTRACT(YEAR FROM c.end_date) * 12 + EXTRACT(MONTH FROM c.end_date)))
        / c.renewal_term_months))::int ELSE 0 END AS k0
    ) a
    CROSS JOIN LATERAL (
      SELECT CASE WHEN r.rolls AND (c.end_date + (a.k0 * c.renewal_term_months) * interval '1 month') < ${t}
                  THEN a.k0 + 1 ELSE a.k0 END AS k
    ) b
    CROSS JOIN LATERAL (
      SELECT (c.end_date + (b.k * COALESCE(c.renewal_term_months, 0)) * interval '1 month')::date AS current_end,
             (c.end_date + (b.k * COALESCE(c.renewal_term_months, 0)) * interval '1 month')::date - COALESCE(c.notice_period_days, 0) AS deadline
    ) e
  )`;
}
