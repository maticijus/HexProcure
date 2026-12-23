import { describe, expect, it, vi } from "vitest";
import { applyExtracted, prefillLines, statedTaxToMinor, taxInputProblem, unmatchedNote, toInvoicePayload, toNoOrderPayload, type PoLineOption, prefillCreditLines, toCreditPayload, applyImportedCreditLines, applyImportedLines, importedNoOrderLines } from "./invoice-draft";

const goods: PoLineOption = { id: "g1", description: "Monitor", kind: "GOODS", quantityOrdered: 2, unitPriceMinor: 10_000 };
const service: PoLineOption = { id: "s1", description: "Install", kind: "SERVICE", quantityOrdered: 1, unitPriceMinor: 50_000 };

describe("prefillLines", () => {
  it("copies goods qty and price, and services as one line at the ordered amount", () => {
    expect(prefillLines([goods, service], "EUR")).toEqual([
      { poLineId: "g1", description: "Monitor", kind: "GOODS", quantity: "2", unitPrice: "100.00" },
      { poLineId: "s1", description: "Install", kind: "SERVICE", quantity: "1", unitPrice: "500.00" },
    ]);
  });
});

describe("toInvoicePayload", () => {
  it("converts to minor units and sends the service amount as authoritative", () => {
    const payload = toInvoicePayload(prefillLines([goods, service], "EUR"), "EUR");
    expect(payload).toEqual([
      { poLineId: "g1", quantity: 2, unitPriceMinor: 10_000 },
      { poLineId: "s1", quantity: 1, unitPriceMinor: 50_000, amountMinor: 50_000 },
    ]);
  });

  it("drops lines with zero quantity", () => {
    const lines = prefillLines([goods], "EUR").map((l) => ({ ...l, quantity: "0" }));
    expect(toInvoicePayload(lines, "EUR")).toEqual([]);
  });

  it("honours zero-decimal currencies", () => {
    const lines = prefillLines([{ ...goods, unitPriceMinor: 1500 }], "JPY");
    expect(lines[0].unitPrice).toBe("1500");
    expect(toInvoicePayload(lines, "JPY")![0].unitPriceMinor).toBe(1500);
  });

  it("toInvoicePayload reads a typed amount without a float", () => {
    const float = vi.spyOn(globalThis, "parseFloat");
    const [line] = prefillLines([goods], "EUR");
    expect(toInvoicePayload([{ ...line, unitPrice: " 19.99 " }], "EUR")).toEqual([{ poLineId: "g1", quantity: 2, unitPriceMinor: 1999 }]);
    expect(float).not.toHaveBeenCalled();
    float.mockRestore();
  });

  it("toInvoicePayload returns null for a price that cannot be read", () => {
    const [line] = prefillLines([goods], "EUR");
    for (const unitPrice of ["", "abc", "1.234", "-1", "1e3"]) {
      expect(toInvoicePayload([{ ...line, unitPrice }], "EUR")).toBeNull();
    }
    expect(toInvoicePayload([{ ...line, quantity: "0", unitPrice: "abc" }], "EUR")).toEqual([]);
  });
});

describe("applyExtracted", () => {
  const proposed = (over: object) => ({
    description: "x", quantity: 1, unitPriceMinor: 0, amountMinor: 0, poLineId: null, confidence: "HIGH" as const, warnings: [], ...over,
  });

  it("overrides matching PO lines", () => {
    const base = prefillLines([goods, service], "EUR");
    const next = applyExtracted(base, [proposed({ poLineId: "g1", quantity: 1, unitPriceMinor: 9_900, amountMinor: 9_900 })], "EUR");
    expect(next[0]).toMatchObject({ quantity: "1", unitPrice: "99.00" });
    expect(base[0].quantity).toBe("2");
  });

  it("uses amountMinor for service lines", () => {
    const next = applyExtracted(prefillLines([service], "EUR"), [proposed({ poLineId: "s1", amountMinor: 45_000 })], "EUR");
    expect(next[0]).toMatchObject({ quantity: "1", unitPrice: "450.00" });
  });

  it("sets lines the extractor did not match to quantity 0", () => {
    const base = prefillLines([goods, service], "EUR");
    const next = applyExtracted(base, [proposed({ poLineId: "g1", quantity: 1, unitPriceMinor: 9_900 })], "EUR");
    expect(next[1]).toMatchObject({ poLineId: "s1", quantity: "1", unitPrice: "0.00" });
    expect(base[1].quantity).toBe("1");
  });
});

describe("unmatchedNote", () => {
  const hit = { description: "x", quantity: 1, unitPriceMinor: 1, amountMinor: 1, poLineId: "g1", confidence: "HIGH" as const, warnings: [] };

  it("the line note names quantity 0 for goods and amount 0 for a service", () => {
    const base = prefillLines([goods, service], "EUR");
    expect(unmatchedNote(base, [hit])).toBe("1 line not found on the invoice: a goods line is set to quantity 0, a service line to amount 0");
    expect(unmatchedNote(base, [])).toBe("2 lines not found on the invoice: a goods line is set to quantity 0, a service line to amount 0");
  });

  it("returns null when every line matched", () => {
    expect(unmatchedNote(prefillLines([goods], "EUR"), [hit])).toBeNull();
  });
});

describe("invoice tax input", () => {
  const draft = (rates: (string | undefined)[]) =>
    rates.map((taxRate, i) => ({ ...prefillLines([goods], "EUR")[0], poLineId: `g${i}`, taxRate }));

  it("sends the rate in basis points on the line it was typed on, even when an earlier line is dropped", () => {
    const [zeroQty, taxed] = draft(["7", "19"]);
    const payload = toInvoicePayload([{ ...zeroQty, quantity: "0" }, taxed], "EUR");
    expect(payload).toEqual([{ poLineId: "g1", quantity: 2, unitPriceMinor: 10_000, taxRateBps: 1900 }]);
  });

  it("leaves the rate out when the field is blank, so it stays unknown", () => {
    expect(toInvoicePayload(draft([undefined, "", "  "]), "EUR")!.every((l) => !("taxRateBps" in l))).toBe(true);
  });

  it("sends a typed 0 as a known rate of 0", () => {
    expect(toInvoicePayload(draft(["0"]), "EUR")![0].taxRateBps).toBe(0);
  });

  it("reports a rate that is not a percent from 0 to 100", () => {
    expect(taxInputProblem(draft(["19"]), "", "EUR")).toBeNull();
    expect(taxInputProblem(draft(["19", "abc"]), "", "EUR")).toMatch(/rate/i);
    expect(taxInputProblem(draft(["100.5"]), "", "EUR")).toMatch(/rate/i);
  });

  it("ignores a bad rate on a line that is not invoiced", () => {
    const [line] = draft(["abc"]);
    expect(taxInputProblem([{ ...line, quantity: "0" }], "", "EUR")).toBeNull();
  });

  it("reports a stated tax that is not an amount, and accepts blank and 0", () => {
    expect(taxInputProblem(draft([]), "", "EUR")).toBeNull();
    expect(taxInputProblem(draft([]), "0", "EUR")).toBeNull();
    expect(taxInputProblem(draft([]), "38.00", "EUR")).toBeNull();
    expect(taxInputProblem(draft([]), "-3", "EUR")).toMatch(/stated tax/i);
    expect(taxInputProblem(draft([]), "3.001", "EUR")).toMatch(/stated tax/i);
  });
});

describe("statedTaxToMinor", () => {
  it("reads a typed total in the currency's minor units, blank as unknown", () => {
    expect(statedTaxToMinor("38.00", "EUR")).toBe(3800);
    expect(statedTaxToMinor("0", "EUR")).toBe(0);
    expect(statedTaxToMinor("  ", "EUR")).toBeNull();
    expect(statedTaxToMinor("1500", "JPY")).toBe(1500);
  });
});

describe("toNoOrderPayload", () => {
  const line = { description: " Audit ", quantity: "2", unitPrice: "12.50", taxRate: "19", costCenterId: "cc1" };

  it("converts typed lines to minor units without an order line", () => {
    expect(toNoOrderPayload([line, { ...line, taxRate: "", unitPrice: "3" }], "EUR")).toEqual([
      { description: "Audit", quantity: 2, unitPriceMinor: 1250, taxRateBps: 1900, costCenterId: "cc1" },
      { description: "Audit", quantity: 2, unitPriceMinor: 300, costCenterId: "cc1" },
    ]);
  });

  it("returns null for a currency, quantity or price that cannot be read", () => {
    expect(toNoOrderPayload([line], "EU")).toBeNull();
    for (const bad of [{ quantity: "0" }, { quantity: "1.5" }, { unitPrice: "" }, { unitPrice: "1.234" }]) {
      expect(toNoOrderPayload([{ ...line, ...bad }], "EUR")).toBeNull();
    }
  });
});

describe("credit note drafts", () => {
  const billed = [
    { poLineId: "g", costCenterId: null, costCenter: null, description: "Laptop", kind: "GOODS", quantity: 4, unitPriceMinor: 1999, lineTotalMinor: 7996, taxRateBps: 750 },
    { poLineId: "s", costCenterId: null, costCenter: null, description: "Setup", kind: "SERVICE", quantity: 1, unitPriceMinor: 5000, lineTotalMinor: 4500, taxRateBps: null },
  ];

  it("prefills everything billed and leaves out a line set to 0", () => {
    const drafts = prefillCreditLines(billed, "EUR");
    expect(drafts.map((l) => [l.quantity, l.unitPrice, l.taxRate])).toEqual([["4", "19.99", "7.5"], ["1", "45.00", ""]]);
    expect(toCreditPayload([drafts[0], { ...drafts[1], unitPrice: "0" }], "EUR")).toEqual([
      { poLineId: "g", quantity: 4, unitPriceMinor: 1999, taxRateBps: 750 },
    ]);
    expect(toCreditPayload(drafts.map((l) => ({ ...l, quantity: "0" })), "EUR")).toBeNull();
  });

  it("builds coded lines for an invoice without an order", () => {
    const [draft] = prefillCreditLines([{ ...billed[0], poLineId: null, kind: null, costCenterId: "cc" }], "EUR");
    expect(toCreditPayload([draft], "EUR")).toEqual([
      { description: "Laptop", quantity: 4, unitPriceMinor: 1999, taxRateBps: 750, costCenterId: "cc" },
    ]);
  });
});

describe("imported e-invoice drafts", () => {
  const file = (description: string, over: { name?: string; quantity?: number; unitPriceMinor?: number; netMinor?: number; taxRateBps?: number | null } = {}) => {
    const { quantity = 2, unitPriceMinor = 1000, netMinor = quantity * unitPriceMinor, taxRateBps = 1900, name } = over;
    return { description, quantity, unitPriceMinor, netMinor, taxRateBps, ...(name === undefined ? {} : { name }) };
  };

  it("imported lines fill order lines by exact description and set the others to 0", () => {
    const lines = prefillLines(
      [
        { id: "a", description: "Desk lamp", kind: "GOODS", quantityOrdered: 9, unitPriceMinor: 900 },
        { id: "b", description: "Fitting hours", kind: "SERVICE", quantityOrdered: 1, unitPriceMinor: 90000 },
        { id: "c", description: "Chair", kind: "GOODS", quantityOrdered: 3, unitPriceMinor: 5000 },
        { id: "d", description: "Desk lamp", kind: "GOODS", quantityOrdered: 1, unitPriceMinor: 900 },
      ],
      "EUR",
    );
    const applied = applyImportedLines(
      lines,
      [file(" desk LAMP "), file("Fitting hours - On site", { name: "Fitting hours", netMinor: 19000 }), file("Desk")],
      "EUR",
    );
    expect(applied.unmatched).toBe(1);
    expect(applied.lines.map((l) => [l.poLineId, l.quantity, l.unitPrice, l.taxRate])).toEqual([
      ["a", "2", "10.00", "19"],
      ["b", "1", "190.00", "19"],
      ["c", "0", "50.00", undefined],
      ["d", "0", "9.00", undefined],
    ]);
  });

  it("matches on the description before the name", () => {
    const lines = prefillLines(
      [
        { id: "a", description: "Lamp", kind: "GOODS", quantityOrdered: 1, unitPriceMinor: 100 },
        { id: "b", description: "Lamp - large", kind: "GOODS", quantityOrdered: 1, unitPriceMinor: 100 },
      ],
      "EUR",
    );
    const applied = applyImportedLines(lines, [file("Lamp - large", { name: "Lamp", quantity: 7 })], "EUR");
    expect(applied.lines.map((l) => l.quantity)).toEqual(["0", "7"]);
  });

  it("an imported draft fills the form without an order and leaves the cost center empty", () => {
    expect(importedNoOrderLines([file("Desk lamp", { quantity: 4, unitPriceMinor: 1250 }), file("", { taxRateBps: null })], "EUR")).toEqual([
      { description: "Desk lamp", quantity: "4", unitPrice: "12.50", taxRate: "19", costCenterId: "" },
      { description: "", quantity: "2", unitPrice: "10.00", taxRate: "", costCenterId: "" },
    ]);
    expect(importedNoOrderLines([], "EUR")).toEqual([]);
  });

  it("imported credit lines keep the billed unit price on goods", () => {
    const billed = (over: Record<string, unknown>) => ({
      poLineId: "a", costCenterId: null, costCenter: null, description: "Desk lamp", kind: "GOODS",
      quantity: 10, unitPriceMinor: 900, lineTotalMinor: 9000, taxRateBps: 1900, ...over,
    });
    const prefill = prefillCreditLines(
      [
        billed({}),
        billed({ poLineId: "b", description: "Fitting hours", kind: "SERVICE", quantity: 1, unitPriceMinor: 50000, lineTotalMinor: 50000 }),
        billed({ poLineId: "c", description: "Chair" }),
      ],
      "EUR",
    );
    const applied = applyImportedCreditLines(
      prefill,
      [file("desk lamp", { taxRateBps: null }), file("Fitting hours", { netMinor: 19000 })],
      "EUR",
    );
    expect(applied.unmatched).toBe(0);
    expect(applied.lines.map((l) => [l.quantity, l.unitPrice, l.taxRate])).toEqual([
      ["2", "9.00", ""],
      ["1", "190.00", "19"],
      ["0", "9.00", "19"],
    ]);
  });
});

describe("credit line price differences", () => {
  const billed = (over: Record<string, unknown>) => ({
    poLineId: "a", costCenterId: null, costCenter: null, description: "Desk lamp", kind: "GOODS",
    quantity: 10, unitPriceMinor: 900, lineTotalMinor: 9000, taxRateBps: 1900, ...over,
  });
  const file = (description: string, unitPriceMinor: number, quantity = 2) => ({
    description, quantity, unitPriceMinor, netMinor: quantity * unitPriceMinor, taxRateBps: 1900,
  });

  it("a credit line whose file price differs from the billed price is counted and keeps the billed price", () => {
    const prefill = prefillCreditLines([billed({}), billed({ poLineId: "b", description: "Chair" })], "EUR");
    const applied = applyImportedCreditLines(prefill, [file("Desk lamp", 1000), file("Chair", 900)], "EUR");
    expect(applied.priceDiffers).toBe(1);
    expect(applied.lines.map((l) => [l.quantity, l.unitPrice])).toEqual([["2", "9.00"], ["2", "9.00"]]);
  });
});

describe("credit line rate", () => {
  it("a credit line without a usable rate in the file starts with an empty rate", () => {
    const prefill = prefillCreditLines(
      [{ poLineId: "a", costCenterId: null, costCenter: null, description: "Desk lamp", kind: "GOODS", quantity: 10, unitPriceMinor: 900, lineTotalMinor: 9000, taxRateBps: 1900 }],
      "EUR",
    );
    const hit = { description: "Desk lamp", quantity: 2, unitPriceMinor: 900, netMinor: 1800, taxRateBps: null };
    expect(applyImportedCreditLines(prefill, [hit], "EUR").lines[0].taxRate).toBe("");
  });
});

describe("unmatched service lines", () => {
  const proposal = { description: "x", quantity: 1, unitPriceMinor: 9_900, amountMinor: 9_900, poLineId: "g1", confidence: "HIGH" as const, warnings: [] };
  const unmatchedService = () => applyExtracted(prefillLines([goods, service], "EUR"), [proposal], "EUR");

  it("an unmatched service line starts at amount 0 and is left out of the save", () => {
    const next = unmatchedService();
    expect(next[1]).toMatchObject({ quantity: "1", unitPrice: "0.00" });
    expect(toInvoicePayload(next, "EUR")).toEqual([{ poLineId: "g1", quantity: 1, unitPriceMinor: 9_900 }]);
    const file = { description: "none", quantity: 1, unitPriceMinor: 1, netMinor: 1, taxRateBps: null };
    const imported = applyImportedLines(prefillLines([goods, service], "EUR"), [file], "EUR").lines;
    expect(imported.map((l) => [l.quantity, l.unitPrice])).toEqual([["0", "100.00"], ["1", "0.00"]]);
    const credit = prefillCreditLines([{ poLineId: "s", costCenterId: null, costCenter: null, description: "Setup", kind: "SERVICE", quantity: 1, unitPriceMinor: 5000, lineTotalMinor: 5000, taxRateBps: null }], "JPY");
    expect(applyImportedCreditLines(credit, [file], "JPY").lines[0]).toMatchObject({ quantity: "1", unitPrice: "0" });
  });

  it("a typed amount on an unmatched service line brings it back into the save", () => {
    const next = unmatchedService().map((l) => (l.kind === "SERVICE" ? { ...l, unitPrice: "12.50" } : l));
    expect(toInvoicePayload(next, "EUR")).toEqual([
      { poLineId: "g1", quantity: 1, unitPriceMinor: 9_900 },
      { poLineId: "s1", quantity: 1, unitPriceMinor: 1250, amountMinor: 1250 },
    ]);
  });

  it("a bad rate on a service line at amount 0 is ignored", () => {
    const next = unmatchedService().map((l) => (l.kind === "SERVICE" ? { ...l, taxRate: "abc" } : l));
    expect(taxInputProblem(next, "", "EUR")).toBeNull();
    expect(taxInputProblem(next.map((l) => ({ ...l, unitPrice: "5.00" })), "", "EUR")).toMatch(/rate/i);
  });

  it("an unreadable amount on a service line still blocks the save", () => {
    const next = unmatchedService().map((l) => (l.kind === "SERVICE" ? { ...l, unitPrice: "abc" } : l));
    expect(toInvoicePayload(next, "EUR")).toBeNull();
    expect(toInvoicePayload(next.map((l) => (l.kind === "SERVICE" ? { ...l, unitPrice: "" } : l)), "EUR")).toEqual([{ poLineId: "g1", quantity: 1, unitPriceMinor: 9_900 }]);
  });
});

describe("the tax category of an imported line", () => {
  const reverse = { description: "Desk lamp", quantity: 2, unitPriceMinor: 1000, netMinor: 2000, taxRateBps: null, taxCategory: "AE" };

  it("rides from an order line match to the create body, without a typed rate", () => {
    const lines = applyImportedLines(prefillLines([{ ...goods, description: "Desk lamp" }], "EUR"), [reverse], "EUR").lines;
    expect(lines[0].taxCategory).toBe("AE");
    expect(toInvoicePayload(lines, "EUR")).toEqual([{ poLineId: "g1", quantity: 2, unitPriceMinor: 1000, taxCategory: "AE" }]);
  });

  it("rides through the lines of an invoice without an order", () => {
    const lines = importedNoOrderLines([reverse, { ...reverse, taxCategory: null }], "EUR").map((l) => ({ ...l, costCenterId: "c1" }));
    expect(toNoOrderPayload(lines, "EUR")).toEqual([
      { description: "Desk lamp", quantity: 2, unitPriceMinor: 1000, taxCategory: "AE", costCenterId: "c1" },
      { description: "Desk lamp", quantity: 2, unitPriceMinor: 1000, costCenterId: "c1" },
    ]);
  });

  it("sends none from a credit note, whose lines come from the credited invoice", () => {
    const credited = prefillCreditLines(
      [{ poLineId: null, costCenterId: "c1", costCenter: "Ops", description: "Desk lamp", kind: "GOODS", quantity: 2, unitPriceMinor: 1000, lineTotalMinor: 2000, taxRateBps: 1900 }],
      "EUR",
    );
    const applied = applyImportedCreditLines(credited, [reverse], "EUR").lines;
    expect(toCreditPayload(applied, "EUR")?.every((l) => !("taxCategory" in l))).toBe(true);
  });
});

describe("resubmit lines keep the tax category of the stored line", () => {
  const stored = [
    { poLineId: "g1", description: "Desk lamp", costCenterId: "c1", quantity: 2, unitPriceMinor: 1000, lineTotalMinor: 2000, taxRateBps: null, taxCategory: "AE" },
    { poLineId: "g2", description: "Chair", costCenterId: null, quantity: 1, unitPriceMinor: 500, lineTotalMinor: 500, taxRateBps: 1900, taxCategory: null },
  ];

  it("an order invoice form starts with the code and sends it again", async () => {
    const { resubmitOrderLines } = await import("./invoice-draft");
    const initial = resubmitOrderLines(stored, [{ id: "g1", description: "Desk lamp" }, { id: "g2", description: "Chair" }]);
    expect(initial.map((l) => l.taxCategory ?? null)).toEqual(["AE", null]);
    const applied = applyImportedLines(prefillLines([{ ...goods, id: "g1", description: "Desk lamp" }], "EUR"), initial, "EUR").lines;
    expect(toInvoicePayload(applied, "EUR")?.[0].taxCategory).toBe("AE");
  });

  it("an invoice without an order sends the code again", async () => {
    const { resubmitNoOrderLines } = await import("./invoice-draft");
    const lines = resubmitNoOrderLines(stored, "EUR");
    expect(toNoOrderPayload(lines.map((l) => ({ ...l, costCenterId: "c1" })), "EUR")?.map((l) => l.taxCategory ?? null)).toEqual(["AE", null]);
  });
});

describe("resubmit of two order lines with one description", () => {
  const line = (poLineId: string, quantity: number, unitPriceMinor: number) => ({
    poLineId, description: "Gasket", costCenterId: null, quantity, unitPriceMinor, lineTotalMinor: quantity * unitPriceMinor, taxRateBps: null, taxCategory: null,
  });

  it("fills each order line with its own stored values, whatever the stored order", async () => {
    const { resubmitOrderLines } = await import("./invoice-draft");
    const orderLines = [{ ...goods, id: "g1", description: "Gasket" }, { ...goods, id: "g2", description: "Gasket" }];
    const initial = resubmitOrderLines([line("g2", 3, 5000), line("g1", 2, 10000)], orderLines);
    const applied = applyImportedLines(prefillLines(orderLines, "EUR"), initial, "EUR").lines;
    expect(applied.map((l) => [l.poLineId, l.quantity, l.unitPrice])).toEqual([["g1", "2", "100.00"], ["g2", "3", "50.00"]]);
  });
});
