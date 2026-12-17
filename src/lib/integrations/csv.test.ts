import { afterEach, beforeEach, describe, it, expect } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCsvConnector, eventToCsvRows, poToCsv, invoiceToCsv, toCsv } from "./csv";

describe("CSV connector", () => {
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
      ],
    },
  };

  it("converts a PO event into header + line rows", () => {
    const rows = eventToCsvRows(poEvent);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      event_id: poEvent.id,
      record_type: "PO_HEADER",
      reference: "po-1",
      supplier: "Acme GmbH",
      total_minor: "19990",
    });
    expect(rows[1]).toMatchObject({
      event_id: poEvent.id,
      record_type: "PO_LINE",
      reference: "po-1",
      description: "Laptop",
      quantity: "10",
    });
  });

  it("escapes commas and quotes in descriptions", () => {
    const event = {
      ...poEvent,
      payload: {
        ...poEvent.payload,
        lines: [{ description: 'Laptop, 14" pro', quantity: 1, unitPriceMinor: 100 }],
      },
    };
    const csv = poToCsv(event);
    expect(csv).toContain('"Laptop, 14"" pro"');
  });

  it("produces stable column order across rows", () => {
    const csv = poToCsv(poEvent);
    const header = csv.split("\n")[0];
    expect(header.split(",").indexOf("record_type")).toBeLessThan(
      header.split(",").indexOf("reference"),
    );
    for (const line of csv.split("\n").filter((l) => l.length > 0).slice(1)) {
      expect(line.split(",").length).toBe(header.split(",").length);
    }
  });

  it("emits invoice rows from INVOICE_APPROVED events", () => {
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
    const rows = eventToCsvRows(event);
    expect(rows[0]).toMatchObject({
      record_type: "INVOICE_HEADER",
      reference: "inv-1",
      invoice_number: "INV-001",
    });
    expect(invoiceToCsv(event)).toContain("INVOICE_HEADER");
  });

  it("throws on unsupported event types", () => {
    expect(() => eventToCsvRows({ id: "x", type: "PO_CANCELLED", payload: {} })).toThrow(
      /unsupported/i,
    );
  });
});

describe("CSV file connector", () => {
  const event = {
    id: "e1",
    type: "INVOICE_APPROVED" as const,
    payload: { invoiceId: "i1", invoiceNumber: "N1", supplier: "S", currency: "EUR", totalMinor: 100 },
  };
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "hx-csv-"));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("writes the row to a per-day, per-type file", async () => {
    const outcome = await createCsvConnector({ dir, now: () => new Date("2026-10-21T10:00:00Z") }).deliver(event);

    expect(outcome.ok).toBe(true);
    const text = await readFile(join(dir, "INVOICE_APPROVED-2026-10-21.csv"), "utf8");
    expect(text).toContain("e1,INVOICE_HEADER,i1");
    expect(text.startsWith("event_id,record_type,")).toBe(true);
  });

  it("appends later events and writes the header once", async () => {
    const connector = createCsvConnector({ dir, now: () => new Date("2026-10-21T10:00:00Z") });
    await connector.deliver(event);
    await connector.deliver({ ...event, id: "e2" });

    const lines = (await readFile(join(dir, "INVOICE_APPROVED-2026-10-21.csv"), "utf8")).trim().split("\n");
    expect(lines).toHaveLength(3);
    expect(lines.filter((l) => l.startsWith("event_id,record_type,"))).toHaveLength(1);
  });

  it("reports a write failure instead of delivering", async () => {
    const outcome = await createCsvConnector({ dir: join(dir, "missing", "x") }).deliver(event);
    expect(outcome.ok).toBe(false);
  });

  it.each(["=SUM(A1)", "+1+1", "-2+3", "@cmd"])("prefixes %s so a spreadsheet reads it as text", (name) => {
    const csv = toCsv([{ supplier: name, cost_center: "IT" }]);
    expect(csv.split("\n")[1]).toContain(`'${name}`);
  });

  it("leaves ordinary and numeric cells alone", () => {
    const csv = toCsv([{ supplier: "Acme", total_minor: "-500", quantity: 3 }]);
    expect(csv.split("\n")[1]).toContain("Acme");
    expect(csv.split("\n")[1]).toContain("-500");
  });
});

describe("invoice CSV tax columns", () => {
  const event = (extra: Record<string, unknown>) => ({
    id: "e3",
    type: "INVOICE_APPROVED" as const,
    payload: { invoiceId: "inv-3", invoiceNumber: "INV-3", supplier: "Acme", currency: "EUR", totalMinor: 10000, purchaseOrderId: "po-3", ...extra },
  });

  it("CSV header ends with tax_minor, gross_minor and credited_invoice", () => {
    const header = invoiceToCsv(event({})).split("\n")[0].split(",");
    expect(header.slice(-3)).toEqual(["tax_minor", "gross_minor", "credited_invoice"]);
  });

  it("fills tax_minor and gross_minor on the invoice header row", () => {
    const row = invoiceToCsv(event({ taxMinor: 1900, grossMinor: 11900 })).split("\n")[1].split(",");
    expect(row.slice(-3)).toEqual(["1900", "11900", ""]);
    expect(row[row.length - 4]).toBe("po-3");
  });

  it("writes an empty cell, not the text null, when tax is unknown", () => {
    const csv = invoiceToCsv(event({ taxMinor: null, grossMinor: null }));
    expect(csv.split("\n")[1].endsWith(",po-3,,,")).toBe(true);
    expect(csv).not.toContain("null");
  });

  it("leaves tax cells empty for a payload from before tax existed", () => {
    expect(invoiceToCsv(event({})).split("\n")[1].endsWith(",po-3,,,")).toBe(true);
  });

  it("PO rows keep empty tax cells", () => {
    const po = poToCsv({ id: "p", type: "PO_CREATED", payload: { purchaseOrderId: "po", supplier: "S", costCenter: "C", currency: "EUR", issuedOn: "2026-01-01", totalMinor: 5, lines: [] } });
    expect(po.split("\n")[1].endsWith(",,")).toBe(true);
  });
});

describe("credit note CSV row", () => {
  const event = {
    id: "e4",
    type: "CREDIT_NOTE_APPROVED" as const,
    payload: {
      creditNoteId: "cn-1",
      creditNoteNumber: "CN-1",
      creditedInvoiceId: "inv-3",
      creditedInvoiceNumber: "INV-3",
      supplier: "Acme",
      currency: "EUR",
      totalMinor: 3998,
      taxMinor: 760,
      grossMinor: 4758,
      purchaseOrderId: null,
    },
  };

  it("the CSV row for a credit note is CREDIT_NOTE_HEADER with positive amounts", () => {
    const [header, row] = invoiceToCsv(event).trim().split("\n").map((l) => l.split(","));
    expect(Object.fromEntries(header.map((column, i) => [column, row[i]]))).toMatchObject({
      record_type: "CREDIT_NOTE_HEADER",
      reference: "cn-1",
      invoice_number: "CN-1",
      supplier: "Acme",
      total_minor: "3998",
      tax_minor: "760",
      gross_minor: "4758",
      purchase_order: "",
      credited_invoice: "INV-3",
    });
  });

  it("the CSV connector takes CREDIT_NOTE_APPROVED", () => {
    expect(createCsvConnector({ dir: "." }).handles).toContain("CREDIT_NOTE_APPROVED");
  });

  it("an invoice without a purchase order leaves the purchase_order cell empty", () => {
    const [header, row] = invoiceToCsv({
      id: "e5",
      type: "INVOICE_APPROVED",
      payload: { invoiceId: "inv-5", invoiceNumber: "NP-1", supplier: "Acme", currency: "EUR", totalMinor: 1, purchaseOrderId: null },
    }).split("\n").map((l) => l.split(","));
    expect(row[header.indexOf("purchase_order")]).toBe("");
  });
});
