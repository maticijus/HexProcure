import { and, asc, eq, gt, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { apiTokens, auditEvents, rfqLines, rfqSuppliers, suppliers, users } from "@/lib/db/schema";
import { RFQ_SENDS_PER_DAY } from "@/domain/sourcing";
import { currentTokenAttribution } from "@/lib/services/actor-context";
import { t } from "@/lib/i18n";
import { audit, DomainError, type Tx } from "@/lib/services/p2p/shared";
import { defaultMailTransport, type MailTransportLike } from "@/lib/services/po-document";
import { assertBuyer, lockRfq, moveRfq, type Rfq } from "./shared";

export type NotEmailedReason = "NOT_CONFIGURED" | "NO_EMAIL" | "SEND_FAILED" | "ARCHIVED";

export interface SendResult {
  status: "SENT";
  emailed: string[];
  notEmailed: { supplierId: string; supplier: string; reason: NotEmailedReason }[];
  /** True when the send went out but its audit row could not be written. */
  auditWarning?: true;
}

interface Recipient {
  supplierId: string;
  name: string;
  email: string | null;
  archived: boolean;
}

/** Counts under a lock on the token row so two parallel sends cannot both pass the limit. */
async function assertSendAllowance(tx: Tx, tokenId: string) {
  await tx.select({ id: apiTokens.id }).from(apiTokens).where(eq(apiTokens.id, tokenId)).for("update");
  const [{ n }] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.entityType, "rfq"),
        eq(auditEvents.action, "SENT"),
        sql`${auditEvents.payload}->'token'->>'id' = ${tokenId}`,
        gt(auditEvents.createdAt, sql`now() - interval '24 hours'`),
      ),
    );
  if (n >= RFQ_SENDS_PER_DAY) throw new DomainError("RATE_LIMITED", t("sourcing.send_limit", { limit: RFQ_SENDS_PER_DAY }));
}

async function moveToSent(rfqId: string, actorUserId: string) {
  return db.transaction(async (tx) => {
    await assertBuyer(tx, actorUserId);
    const token = currentTokenAttribution();
    if (token) await assertSendAllowance(tx, token.id);
    const rfq = await lockRfq(tx, rfqId);
    await moveRfq(tx, rfq, "SENT", "send");
    const recipients: Recipient[] = await tx
      .select({ supplierId: suppliers.id, name: suppliers.name, email: suppliers.email, archived: sql<boolean>`${suppliers.archivedAt} IS NOT NULL` })
      .from(rfqSuppliers)
      .innerJoin(suppliers, eq(suppliers.id, rfqSuppliers.supplierId))
      .where(eq(rfqSuppliers.rfqId, rfqId))
      .orderBy(asc(suppliers.name));
    if (recipients.length === 0) throw new DomainError("INVALID_STATE", "Invite at least one supplier before sending");
    const lines = await tx.select().from(rfqLines).where(eq(rfqLines.rfqId, rfqId)).orderBy(asc(rfqLines.position));
    if (lines.length === 0) throw new DomainError("INVALID_STATE", "Add at least one line before sending");
    await audit(tx, "rfq", rfqId, "SENT", actorUserId, { supplierCount: recipients.length });
    return { rfq, recipients, lines };
  });
}

function mailBody(rfq: Rfq, lines: { description: string; quantity: number; unit: string | null }[], agentOwner: string | null): string {
  const rows = lines.map((l, i) => `${i + 1}. ${l.description} - ${l.quantity}${l.unit ? ` ${l.unit}` : ""}`);
  return [
    `Request for quotation ${rfq.number}: ${rfq.title}`,
    rfq.description ?? "",
    "Items:",
    ...rows,
    `Currency: ${rfq.currency}`,
    rfq.dueDate ? `Please reply by ${rfq.dueDate} with a unit price for every item.` : "Please reply with a unit price for every item.",
    "HexProcure on behalf of your customer.",
    agentOwner ? t("sourcing.mail_agent_line", { owner: agentOwner }) : "",
  ]
    .filter((part) => part !== "")
    .join("\n\n");
}

/** Mail goes only to the address stored on each invited supplier. Delivery problems never undo the send. */
export async function sendRfq(
  rfqId: string,
  actorUserId: string,
  transport: MailTransportLike | null = defaultMailTransport(),
): Promise<SendResult> {
  const { rfq, recipients, lines } = await moveToSent(rfqId, actorUserId);
  const result: SendResult = { status: "SENT", emailed: [], notEmailed: [] };
  const [owner] = currentTokenAttribution() ? await db.select({ name: users.name }).from(users).where(eq(users.id, actorUserId)) : [];
  const text = mailBody(rfq, lines, owner?.name ?? null);
  for (const r of recipients) {
    const miss = (reason: NotEmailedReason) => result.notEmailed.push({ supplierId: r.supplierId, supplier: r.name, reason });
    if (r.archived) miss("ARCHIVED");
    else if (!r.email) miss("NO_EMAIL");
    else if (!transport) miss("NOT_CONFIGURED");
    else {
      try {
        await transport({ to: [r.email], subject: `Request for quotation ${rfq.number} - ${rfq.title}`, text });
        result.emailed.push(r.email);
      } catch {
        miss("SEND_FAILED");
      }
    }
  }
  try {
    await db.transaction((tx) =>
      audit(tx, "rfq", rfqId, "EMAILED", actorUserId, { emailed: result.emailed.length, notEmailed: result.notEmailed.length }),
    );
  } catch (error) {
    console.error(`RFQ ${rfqId} was sent and mailed but the EMAILED audit row failed`, error);
    result.auditWarning = true;
  }
  return result;
}
