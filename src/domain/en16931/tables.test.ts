import { describe, expect, it } from "vitest";
import { CII_TABLE } from "./binding-cii";
import { UBL_CREDIT_NOTE_TABLE, UBL_TABLE } from "./binding-ubl";

// The 93 fields and 20 groups that the 223 business rules name (research/rule-table.md of the run).
const GROUPS = "BG-3 BG-4 BG-5 BG-8 BG-10 BG-11 BG-12 BG-14 BG-15 BG-16 BG-17 BG-20 BG-21 BG-23 BG-24 BG-25 BG-26 BG-27 BG-28 BG-32".split(" ");
const FIELDS = (
  "BT-1 BT-2 BT-3 BT-5 BT-6 BT-7 BT-8 BT-18 BT-21 BT-24 BT-25 BT-27 BT-29 BT-30 BT-31 BT-32 BT-34 BT-40 BT-44 BT-46 BT-47 BT-48 BT-49 BT-55 " +
  "BT-59 BT-60 BT-61 BT-62 BT-63 BT-69 BT-71 BT-72 BT-73 BT-74 BT-80 BT-81 BT-84 BT-87 BT-92 BT-93 BT-95 BT-96 BT-97 BT-98 BT-99 BT-100 " +
  "BT-102 BT-103 BT-104 BT-105 BT-106 BT-107 BT-108 BT-109 BT-110 BT-111 BT-112 BT-113 BT-114 BT-115 BT-116 BT-117 BT-118 BT-119 BT-120 " +
  "BT-121 BT-122 BT-125 BT-126 BT-129 BT-130 BT-131 BT-134 BT-135 BT-136 BT-137 BT-139 BT-140 BT-141 BT-142 BT-144 BT-145 BT-146 BT-148 " +
  "BT-150 BT-151 BT-152 BT-153 BT-157 BT-158 BT-159 BT-160 BT-161"
).split(" ");
// The fields the mapper of today reads on top of that list.
const MAPPER_FIELDS = ["BT-9", "BT-13", "BT-28", "BT-45", "BT-154"];

const tables = { UBL: UBL_TABLE, UBL_CREDIT_NOTE: UBL_CREDIT_NOTE_TABLE, CII: CII_TABLE };

describe("binding tables", () => {
  it("counts 93 fields and 20 groups in the lists above", () => {
    expect(new Set(FIELDS).size).toBe(93);
    expect(new Set(GROUPS).size).toBe(20);
  });

  for (const [name, table] of Object.entries(tables)) {
    describe(name, () => {
      const ids = new Set(table.map((row) => row.id));

      it("has a row for each of the 93 fields and 20 groups and for the fields the mapper reads", () => {
        expect(FIELDS.filter((id) => !ids.has(id))).toEqual([]);
        expect(GROUPS.filter((id) => !ids.has(id))).toEqual([]);
        expect(MAPPER_FIELDS.filter((id) => !ids.has(id))).toEqual([]);
      });

      it("hangs every row under ROOT or under a group that has a row", () => {
        for (const row of table) {
          expect(row.group === "ROOT" || ids.has(row.group), `${row.id} under ${row.group}`).toBe(true);
          expect(row.group.startsWith("BT-"), row.id).toBe(false);
          expect(row.id).toMatch(/^(B[TG]-\d+(-\d+)?|TAX-(CATEGORY|TOTAL|SUBTOTAL)|CODE|RATE|SCHEME|EXEMPTION-REASON(-CODE)?|AMOUNT)$/);
        }
      });

      it("writes every step as a canonical name, with at most one predicate", () => {
        for (const row of table) {
          for (const step of row.path.match(/(?:[^/[]|\[[^\]]*\])+/g) ?? []) {
            expect(step, `${row.id} ${row.path}`).toMatch(/^([a-z]+:[A-Za-z]+|\.)(\[[A-Za-z:/@$0-9-]+!?~?=[A-Za-z0-9|$-]+\])?$/);
          }
        }
      });

      it("reads every tax category, of any scheme or type code, with its scheme in a TAX-CATEGORY group", () => {
        const groups = table.filter((row) => row.id === "TAX-CATEGORY").map((row) => row.group);
        expect(groups).toEqual(["BG-20", "BG-21", "BG-23", "BG-25", "BG-27", "BG-28"]);
        expect(table.filter((row) => row.group === "TAX-CATEGORY").map((row) => row.id)).toEqual([
          "CODE",
          "RATE",
          "SCHEME",
          "EXEMPTION-REASON",
          "EXEMPTION-REASON-CODE",
        ]);
      });

      it("gives every group id a row under it, and no field id one (the binder tells groups from fields by that)", () => {
        const groupIds = new Set(table.map((row) => row.group));
        for (const row of table) {
          const group = row.id.startsWith("BG-") || row.id.startsWith("TAX-");
          expect(groupIds.has(row.id), row.id).toBe(group);
        }
      });

      it("asks for an attribute only on a field", () => {
        for (const row of table) if (row.attr) expect(row.id.startsWith("BT-"), row.id).toBe(true);
        expect(table.find((row) => row.id === "BT-130")?.attr).toBe("unitCode");
        expect(table.find((row) => row.id === "BT-150")?.attr).toBe("unitCode");
      });
    });
  }

  it("reads each UBL TaxTotal with its amount and its subtotal amounts in TAX-TOTAL; CII has no such element", () => {
    for (const table of [UBL_TABLE, UBL_CREDIT_NOTE_TABLE]) {
      expect(table.filter((row) => /TAX-(SUB)?TOTAL/.test(row.id + row.group)).map((row) => `${row.group} ${row.id} ${row.path}`)).toEqual([
        "ROOT TAX-TOTAL cac:TaxTotal",
        "TAX-TOTAL AMOUNT cbc:TaxAmount",
        "TAX-TOTAL TAX-SUBTOTAL cac:TaxSubtotal",
        "TAX-SUBTOTAL AMOUNT cbc:TaxAmount",
      ]);
    }
    expect(CII_TABLE.some((row) => row.id === "TAX-TOTAL")).toBe(false);
  });

  it("keeps the credit note apart from the invoice", () => {
    const lines = (table: typeof UBL_TABLE) => table.find((row) => row.id === "BG-25")?.path;
    expect(lines(UBL_TABLE)).toBe("cac:InvoiceLine");
    expect(lines(UBL_CREDIT_NOTE_TABLE)).toBe("cac:CreditNoteLine");
    expect(UBL_TABLE.find((row) => row.id === "BT-3")?.path).toBe("cbc:InvoiceTypeCode");
    expect(UBL_CREDIT_NOTE_TABLE.find((row) => row.id === "BT-3")?.path).toBe("cbc:CreditNoteTypeCode");
  });

  it("starts every CII path in the exchanged document, the transaction or the context", () => {
    for (const row of CII_TABLE.filter((r) => r.group === "ROOT")) {
      expect(row.path, row.id).toMatch(/^rsm:(ExchangedDocumentContext|ExchangedDocument|SupplyChainTradeTransaction)\//);
    }
  });
});
