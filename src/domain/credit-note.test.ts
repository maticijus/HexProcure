import { describe, it, expect } from "vitest";
import { checkCreditNote, type CreditLine, type CreditNoteContext } from "./credit-note";

const goods = (quantity: number, netMinor = quantity * 100): CreditLine => ({
  poLineId: "goods",
  costCenterId: null,
  quantity,
  netMinor,
});
const onOrder = (over: Partial<CreditNoteContext> = {}): CreditNoteContext => ({
  invoiceNetMinor: 1_500,
  hasOrder: true,
  billedByPoLine: {
    goods: { kind: "GOODS", quantity: 10, netMinor: 1_000 },
    service: { kind: "SERVICE", quantity: 1, netMinor: 500 },
  },
  consumedByCostCenter: {},
  creditedBefore: [],
  ...over,
});
const service = (netMinor: number): CreditLine => ({ poLineId: "service", costCenterId: null, quantity: 1, netMinor });
const coded = (costCenterId: string, netMinor: number): CreditLine => ({ poLineId: null, costCenterId, quantity: 1, netMinor });

describe("checkCreditNote", () => {
  it("passes a credit up to everything the invoice billed", () => {
    expect(checkCreditNote(onOrder(), [goods(10), service(500)])).toEqual([]);
  });

  it("flags the invoice net once earlier credit notes are counted", () => {
    const found = checkCreditNote(onOrder({ creditedBefore: [service(500)] }), [goods(1, 1_001)]);
    expect(found).toEqual([
      expect.objectContaining({ type: "OVER_CREDITED", invoiceLineIndex: 0, basis: "amount", figures: { actual: 1_501, expected: 1_500 } }),
    ]);
  });

  it("caps goods by quantity and services by amount per order line", () => {
    expect(checkCreditNote(onOrder({ creditedBefore: [goods(8)] }), [goods(3, 1)])).toEqual([
      expect.objectContaining({ poLineId: "goods", basis: "quantity", figures: { actual: 11, expected: 10 } }),
    ]);
    expect(checkCreditNote(onOrder(), [service(200), service(301)])).toEqual([
      expect.objectContaining({ poLineId: "service", invoiceLineIndex: 1, basis: "amount", figures: { actual: 501, expected: 500 } }),
    ]);
  });

  it("caps an invoice without an order by what it consumed per cost center", () => {
    const ctx = onOrder({
      hasOrder: false,
      billedByPoLine: {},
      consumedByCostCenter: { it: 1_000, ops: 500 },
      creditedBefore: [coded("ops", 400)],
    });
    expect(checkCreditNote(ctx, [coded("it", 1_000)])).toEqual([]);
    expect(checkCreditNote(ctx, [coded("ops", 101)])).toEqual([
      expect.objectContaining({ type: "OVER_CREDITED", figures: { actual: 501, expected: 500 } }),
    ]);
  });
});
