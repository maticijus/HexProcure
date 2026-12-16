import { describe, expect, it } from "vitest";
import { summarizeAccruals, type AccrualLine } from "./accruals";

const goods = (over: Partial<AccrualLine> = {}): AccrualLine => ({
  key: "Acme",
  currency: "EUR",
  poStatus: "OPEN",
  kind: "GOODS",
  quantityOrdered: 10,
  unitPriceMinor: 1_000,
  receivedQty: 0,
  invoicedQty: 0,
  invoicedAmountMinor: 0,
  accepted: false,
  ...over,
});

describe("summarizeAccruals", () => {
  it("goods: received not invoiced and open commitment per line", () => {
    const { totals } = summarizeAccruals([goods({ receivedQty: 6, invoicedQty: 2 })]);
    expect(totals).toEqual([{ currency: "EUR", receivedNotInvoicedMinor: 4_000, openCommitmentMinor: 4_000 }]);
  });

  it("never sums mixed currencies", () => {
    const { totals, rows } = summarizeAccruals([
      goods({ receivedQty: 1 }),
      goods({ currency: "USD", key: "Globex", receivedQty: 3 }),
    ]);
    expect(totals).toEqual([
      { currency: "EUR", receivedNotInvoicedMinor: 1_000, openCommitmentMinor: 9_000 },
      { currency: "USD", receivedNotInvoicedMinor: 3_000, openCommitmentMinor: 7_000 },
    ]);
    expect(rows.map((r) => `${r.currency}:${r.key}`)).toEqual(["EUR:Acme", "USD:Globex"]);
  });

  it("service line: accepted amount minus invoiced amount, unaccepted is open commitment", () => {
    const service = goods({ kind: "SERVICE", quantityOrdered: 1, unitPriceMinor: 50_000 });
    const accepted = summarizeAccruals([{ ...service, accepted: true, invoicedAmountMinor: 20_000 }]).totals[0];
    expect(accepted).toMatchObject({ receivedNotInvoicedMinor: 30_000, openCommitmentMinor: 0 });
    const pending = summarizeAccruals([service]).totals[0];
    expect(pending).toMatchObject({ receivedNotInvoicedMinor: 0, openCommitmentMinor: 50_000 });
  });

  it("cancelled purchase orders count for nothing", () => {
    const out = summarizeAccruals([goods({ poStatus: "CANCELLED", receivedQty: 5 })]);
    expect(out).toEqual({ totals: [], rows: [] });
  });

  it("closed purchase orders keep received-not-invoiced but carry no commitment", () => {
    const { totals } = summarizeAccruals([goods({ poStatus: "CLOSED", receivedQty: 4, quantityOrdered: 10 })]);
    expect(totals[0]).toMatchObject({ receivedNotInvoicedMinor: 4_000, openCommitmentMinor: 0 });
  });

  it("over-invoiced clamps to zero", () => {
    const { totals } = summarizeAccruals([
      goods({ receivedQty: 2, invoicedQty: 5 }),
      goods({ kind: "SERVICE", accepted: true, quantityOrdered: 1, unitPriceMinor: 100, invoicedAmountMinor: 900 }),
      goods({ receivedQty: 12, quantityOrdered: 10 }),
    ]);
    expect(totals[0].receivedNotInvoicedMinor).toBe(12_000);
    expect(totals[0].openCommitmentMinor).toBe(8_000);
  });

  it("groups rows by key per currency and drops all-zero rows", () => {
    const { rows } = summarizeAccruals([
      goods({ key: "A", receivedQty: 1 }),
      goods({ key: "A", receivedQty: 2 }),
      goods({ key: "B", quantityOrdered: 5, receivedQty: 5, invoicedQty: 5 }),
    ]);
    expect(rows).toEqual([{ key: "A", currency: "EUR", receivedNotInvoicedMinor: 3_000, openCommitmentMinor: 17_000 }]);
  });

  it("rejects fractional minor units", () => {
    expect(() => summarizeAccruals([goods({ unitPriceMinor: 10.5 })])).toThrow();
  });
});
