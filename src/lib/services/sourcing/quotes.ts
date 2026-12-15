import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { quoteLines, quotes, rfqLines, rfqSuppliers } from "@/lib/db/schema";
import { canReceiveQuotes, missingLineIds, quoteTotalMinor, replaceBlocker } from "@/domain/sourcing";
import { currentTokenAttribution } from "@/lib/services/actor-context";
import { assertTotalWithinLimit, audit, DomainError, type Tx } from "@/lib/services/p2p/shared";
import type { QuoteInput } from "./input";
import { assertBuyer, lockRfq, type Rfq } from "./shared";

async function loadRfqLines(tx: Tx, rfqId: string) {
  return tx.select({ id: rfqLines.id, quantity: rfqLines.quantity }).from(rfqLines).where(eq(rfqLines.rfqId, rfqId));
}

async function assertInvited(tx: Tx, rfqId: string, supplierId: string) {
  const [row] = await tx
    .select()
    .from(rfqSuppliers)
    .where(and(eq(rfqSuppliers.rfqId, rfqId), eq(rfqSuppliers.supplierId, supplierId)));
  if (!row) throw new DomainError("VALIDATION", "Supplier was not invited to this RFQ");
}

function assertPricesBelongToRfq(lineIds: Set<string>, prices: QuoteInput["prices"]) {
  const seen = new Set<string>();
  for (const p of prices) {
    if (!lineIds.has(p.rfqLineId)) throw new DomainError("VALIDATION", "prices must refer to lines of this RFQ");
    if (seen.has(p.rfqLineId)) throw new DomainError("VALIDATION", "prices must not repeat a line");
    seen.add(p.rfqLineId);
  }
}

async function upsertQuote(tx: Tx, rfq: Rfq, supplierId: string, input: QuoteInput, actorUserId: string, existing?: { id: string }) {
  const fields = {
    status: "RECEIVED" as const,
    validUntil: input.validUntil,
    leadTimeDays: input.leadTimeDays,
    notes: input.notes,
    receivedAt: new Date(),
    enteredBy: actorUserId,
    enteredByTokenId: currentTokenAttribution()?.id ?? null,
  };
  if (existing) {
    await tx.update(quotes).set(fields).where(eq(quotes.id, existing.id));
    await tx.delete(quoteLines).where(eq(quoteLines.quoteId, existing.id));
    return existing.id;
  }
  const [created] = await tx.insert(quotes).values({ rfqId: rfq.id, supplierId, ...fields }).returning();
  return created.id;
}

export async function recordQuote(rfqId: string, supplierId: string, input: QuoteInput, actorUserId: string) {
  return db.transaction(async (tx) => {
    await assertBuyer(tx, actorUserId);
    const rfq = await lockRfq(tx, rfqId);
    if (!canReceiveQuotes(rfq.status)) {
      throw new DomainError("INVALID_STATE", `Cannot record a quote on an RFQ in status ${rfq.status}`);
    }
    await assertInvited(tx, rfqId, supplierId);
    const lines = await loadRfqLines(tx, rfqId);
    assertPricesBelongToRfq(new Set(lines.map((l) => l.id)), input.prices);
    const quantity = new Map(lines.map((l) => [l.id, l.quantity]));
    assertTotalWithinLimit(input.prices.map((p) => ({ quantity: quantity.get(p.rfqLineId)!, unitPriceMinor: p.unitPriceMinor })));
    const [existing] = await tx
      .select()
      .from(quotes)
      .where(and(eq(quotes.rfqId, rfqId), eq(quotes.supplierId, supplierId)));
    const tokenId = currentTokenAttribution()?.id ?? null;
    const agentEntered = existing !== undefined && tokenId !== null && existing.enteredByTokenId === tokenId;
    const blocker = replaceBlocker(existing && { ...existing, enteredByAgent: agentEntered }, input, { today: new Date().toISOString().slice(0, 10), byToken: currentTokenAttribution() !== null });
    if (blocker) throw new DomainError("FORBIDDEN", blocker);
    const quoteId = await upsertQuote(tx, rfq, supplierId, input, actorUserId, existing);
    await tx.insert(quoteLines).values(input.prices.map((p) => ({ quoteId, ...p })));
    const priceMap = Object.fromEntries(input.prices.map((p) => [p.rfqLineId, p.unitPriceMinor]));
    const totalMinor = quoteTotalMinor(lines, priceMap, rfq.currency);
    await audit(tx, "rfq", rfqId, "QUOTE_RECORDED", actorUserId, {
      quoteId,
      supplierId,
      totalMinor,
      currency: rfq.currency,
      replaced: existing !== undefined,
      previousValidUntil: existing?.validUntil ?? null,
      validUntil: input.validUntil,
    });
    return { quoteId, complete: missingLineIds(lines, priceMap).length === 0, totalMinor };
  });
}

export async function withdrawQuote(rfqId: string, quoteId: string, actorUserId: string) {
  return db.transaction(async (tx) => {
    await assertBuyer(tx, actorUserId);
    const rfq = await lockRfq(tx, rfqId);
    if (rfq.status !== "SENT" && rfq.status !== "CLOSED") {
      throw new DomainError("INVALID_STATE", `Cannot withdraw a quote on an RFQ in status ${rfq.status}`);
    }
    const [quote] = await tx.select().from(quotes).where(and(eq(quotes.id, quoteId), eq(quotes.rfqId, rfqId)));
    if (!quote) throw new DomainError("NOT_FOUND", "Quote not found");
    if (quote.status === "WITHDRAWN") throw new DomainError("INVALID_STATE", "Quote is already withdrawn");
    const token = currentTokenAttribution();
    if (token && quote.enteredByTokenId !== token.id) {
      throw new DomainError("FORBIDDEN", "This quote was not entered by this token; a person must withdraw it");
    }
    await tx.update(quotes).set({ status: "WITHDRAWN" }).where(eq(quotes.id, quoteId));
    await audit(tx, "rfq", rfqId, "QUOTE_WITHDRAWN", actorUserId, { quoteId, supplierId: quote.supplierId });
    return { status: "WITHDRAWN" as const };
  });
}
