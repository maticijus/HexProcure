import { describe, it, expect } from "vitest";
import { poEventToQboPurchaseOrder, invoiceEventToQboBill } from "./qbo";
import { createQboConnector } from "./qbo-connector";

describe("QBO mappers", () => {
  const poEvent = {
    id: "e1",
    type: "PO_CREATED" as const,
    payload: {
      purchaseOrderId: "po-1",
      supplier: "Acme GmbH",
      currency: "EUR",
      costCenter: "IT",
      issuedOn: "2026-08-24",
      totalMinor: 19990,
      lines: [
        { description: "Laptop", quantity: 10, unitPriceMinor: 1999 },
        { description: "Dock", quantity: 1, unitPriceMinor: 0 },
      ],
    },
  };

  it("maps a PO event to QBO PurchaseOrder shape", () => {
    const q = poEventToQboPurchaseOrder(poEvent, "V42");
    expect(q.VendorRef).toEqual({ value: "V42", name: "Acme GmbH" });
    expect(q.CurrencyRef).toEqual({ value: "EUR" });
    expect(q.ClassRef).toEqual({ value: "IT" });
    expect(q.Line[0].AccountBasedExpenseLineDetail).toEqual({ ClassRef: { value: "IT" } });
    expect(q.TxnDate).toBe("2026-08-24");
    expect(q.Line).toHaveLength(2);
    expect(q.Line[0]).toMatchObject({
      DetailType: "AccountBasedExpenseLineDetail",
      Description: "Laptop",
      Amount: 199.9,
    });
  });

  it("converts minor units to decimal amounts without float drift", () => {
    const q = poEventToQboPurchaseOrder(poEvent, "V42");
    expect(q.Line[0].Amount).toBeCloseTo(199.9, 10);
    expect(q.TotalAmt).toBeCloseTo(199.9, 10);
  });

  it("maps an approved invoice to QBO Bill shape", () => {
    const event = {
      id: "e2",
      type: "INVOICE_APPROVED" as const,
      payload: {
        invoiceId: "inv-1",
        invoiceNumber: "INV-001",
        supplier: "Acme GmbH",
        currency: "EUR",
        totalMinor: 5000,
        purchaseOrderId: "po-1",
      },
    };
    const b = invoiceEventToQboBill(event, "V42");
    expect(b).toMatchObject({
      VendorRef: { value: "V42", name: "Acme GmbH" },
      DocNumber: "INV-001",
      CurrencyRef: { value: "EUR" },
      TotalAmt: 50,
    });
    expect(b.Links?.[0]).toMatchObject({ HexProcureInvoiceId: "inv-1" });
  });

  it("rejects events with missing supplier", () => {
    const bad = { ...poEvent, payload: { ...poEvent.payload, supplier: undefined } };
    expect(() => poEventToQboPurchaseOrder(bad, "V42")).toThrow(/supplier/i);
  });

  it("rejects non-PO event types", () => {
    expect(() =>
      poEventToQboPurchaseOrder({ id: "x", type: "INVOICE_APPROVED", payload: {} }, "V42"),
    ).toThrow(/PO_CREATED/);
  });
});

describe("QBO bill with tax in the payload", () => {
  it("QBO bill TotalAmt is the net total when the payload carries tax", () => {
    const bill = invoiceEventToQboBill(
      {
        id: "e9",
        type: "INVOICE_APPROVED",
        payload: {
          invoiceId: "inv-9",
          invoiceNumber: "INV-9",
          supplier: "Acme GmbH",
          currency: "EUR",
          totalMinor: 10000,
          taxMinor: 1900,
          grossMinor: 11900,
          purchaseOrderId: "po-9",
        },
      },
      "V42",
    );
    expect(bill.TotalAmt).toBe(100);
    expect(JSON.stringify(bill)).not.toMatch(/119|Tax/);
  });
});

describe("QBO and credit notes", () => {
  const event = {
    id: "e10",
    type: "CREDIT_NOTE_APPROVED" as const,
    payload: { creditNoteId: "cn-1", supplier: "Acme GmbH", currency: "EUR", totalMinor: 3998 },
  };

  it("the QBO connector does not handle CREDIT_NOTE_APPROVED and the bill mapper rejects it", () => {
    expect(createQboConnector().handles).toEqual(["PO_CREATED", "INVOICE_APPROVED"]);
    expect(() => invoiceEventToQboBill(event, "V42")).toThrow("Expected INVOICE_APPROVED event, got CREDIT_NOTE_APPROVED");
  });

  it("the purchase order mapper rejects CREDIT_NOTE_APPROVED too", () => {
    expect(() => poEventToQboPurchaseOrder(event, "V42")).toThrow();
  });

  it("a bill for an invoice without a purchase order links no purchase order", () => {
    const bill = invoiceEventToQboBill(
      {
        id: "e11",
        type: "INVOICE_APPROVED",
        payload: { invoiceId: "inv-11", supplier: "Acme GmbH", currency: "EUR", totalMinor: 100, purchaseOrderId: null },
      },
      "V42",
    );
    expect(JSON.stringify(bill)).not.toContain("PurchaseOrderId");
  });
});
