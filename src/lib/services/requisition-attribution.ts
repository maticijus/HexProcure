import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { auditEvents } from "@/lib/db/schema";

/** Requisition id to the label of the agent that entered the prices it was awarded on. Absent when a person did. */
export async function agentPriceLabels(requisitionIds: string[]): Promise<Map<string, string>> {
  if (requisitionIds.length === 0) return new Map();
  const rows = await db
    .select({ id: auditEvents.entityId, label: sql<string | null>`${auditEvents.payload}->>'quoteEnteredByAgent'` })
    .from(auditEvents)
    .where(and(eq(auditEvents.entityType, "requisition"), eq(auditEvents.action, "CREATED"), inArray(auditEvents.entityId, requisitionIds)));
  return new Map(rows.flatMap((r) => (r.label ? [[r.id, r.label] as const] : [])));
}

/** Requisition id to the label of the agent token it was created or submitted through, read from the attribution
 *  stored on its audit rows when the action happened. Only the last SUBMITTED row counts, so the label goes away
 *  after a person resubmits. Absent when a person (or a user token) did it. */
export async function agentSubmitters(requisitionIds: string[]): Promise<Map<string, { label: string; submitted: boolean }>> {
  if (requisitionIds.length === 0) return new Map();
  const rows = await db
    .select({
      id: auditEvents.entityId,
      action: auditEvents.action,
      kind: sql<string | null>`${auditEvents.payload}->'token'->>'kind'`,
      label: sql<string | null>`${auditEvents.payload}->'token'->>'label'`,
    })
    .from(auditEvents)
    .where(and(eq(auditEvents.entityType, "requisition"), inArray(auditEvents.action, ["CREATED", "SUBMITTED"]), inArray(auditEvents.entityId, requisitionIds)))
    .orderBy(auditEvents.createdAt);
  // Oldest first, so a later row wins. An agent row of the last SUBMITTED makes it "submitted"; otherwise an agent CREATED row makes it "created".
  const created = new Map<string, string>();
  const submitted = new Map<string, string | null>();
  for (const r of rows) {
    const agent = r.kind === "agent" && r.label ? r.label : null;
    if (r.action === "SUBMITTED") submitted.set(r.id, agent);
    else if (agent) created.set(r.id, agent);
  }
  const out = new Map<string, { label: string; submitted: boolean }>();
  for (const id of requisitionIds) {
    const last = submitted.get(id);
    if (last) out.set(id, { label: last, submitted: true });
    else if (created.has(id)) out.set(id, { label: created.get(id)!, submitted: false });
  }
  return out;
}

/** What is being bought: the first line (by description, so it is stable) and how many more there are. */
export async function requisitionSummaries(requisitionIds: string[]): Promise<Map<string, { first: string; more: number }>> {
  if (requisitionIds.length === 0) return new Map();
  const { rows } = await db.execute(sql`
    SELECT requisition_id AS id, description AS first, (n - 1)::int AS more FROM (
      SELECT requisition_id, description,
             row_number() OVER (PARTITION BY requisition_id ORDER BY description, id) AS rn,
             count(*) OVER (PARTITION BY requisition_id) AS n
      FROM requisition_lines
      WHERE requisition_id IN (${sql.join(requisitionIds.map((i) => sql`${i}::uuid`), sql`, `)})
    ) x WHERE rn = 1`);
  return new Map((rows as { id: string; first: string; more: number }[]).map((r) => [r.id, { first: r.first, more: r.more }]));
}
