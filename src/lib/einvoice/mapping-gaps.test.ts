import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { mapEInvoice } from "@/domain/einvoice";
import { readEInvoiceXml } from "./xml-tree";

const dir = (folder: string, name: string) => new URL(`./__fixtures__/${folder}${name}`, import.meta.url);
const official = (set: "examples-ubl" | "examples-cii", name: string) =>
  mapEInvoice(readEInvoiceXml(readFileSync(dir(`en16931/${set}/`, name))));

describe("official examples with allowances and charges", () => {
  it("UBL guide example 2 carries both totals and the three values", () => {
    const draft = official("examples-ubl", "guide-example2.xml");
    expect(draft.currency).toBe("NOK");
    expect(draft.allowanceTotalMinor).toBe(10000);
    expect(draft.chargeTotalMinor).toBe(10000);
    const value = (code: string) => draft.warnings.find((w) => w.code === code)?.value;
    expect(value("ALLOWANCE_LEFT_OUT")).toBe("100.00 NOK");
    expect(value("CHARGE_LEFT_OUT")).toBe("100.00 NOK");
    expect(value("LINES_DO_NOT_ADD_UP")).toBe("28.96 NOK");
  });

  it("UBL guide example 3 has a charge and no allowance", () => {
    const draft = official("examples-ubl", "guide-example3.xml");
    expect(draft.allowanceTotalMinor).toBe(0);
    expect(draft.chargeTotalMinor).toBe(10000);
    expect(draft.warnings.filter((w) => w.value).map((w) => [w.code, w.value])).toEqual([
      ["CHARGE_LEFT_OUT", "100.00 DKK"],
      ["LINES_DO_NOT_ADD_UP", "100.00 DKK"],
    ]);
  });

  it("CII example 3 reads the same charge as its UBL twin", () => {
    const draft = official("examples-cii", "CII_example3.xml");
    expect(draft.chargeTotalMinor).toBe(10000);
    expect(draft.warnings.find((w) => w.code === "CHARGE_LEFT_OUT")?.value).toBe("100.00 DKK");
  });

  it("every example that warns of a left out allowance or charge names an amount and holds the total", () => {
    for (const [set, name] of [
      ["examples-ubl", "issue116.xml"],
      ["examples-ubl", "ubl-tc434-example5.xml"],
      ["examples-cii", "CII_example5.xml"],
      ["examples-cii", "CII_business_example_02.xml"],
      ["examples-cii", "XRechnung-O.xml"],
    ] as const) {
      const draft = official(set, name);
      for (const w of draft.warnings.filter((x) => x.code === "ALLOWANCE_LEFT_OUT" || x.code === "CHARGE_LEFT_OUT")) {
        expect(w.value, `${name} ${w.code}`).toMatch(/^\d+\.\d{2} [A-Z]{3}$/);
      }
      const left = draft.warnings.some((w) => w.code === "ALLOWANCE_LEFT_OUT");
      expect(left ? (draft.allowanceTotalMinor ?? 0) > 0 : draft.allowanceTotalMinor === 0, `${name} allowance`).toBe(true);
    }
  });
});

describe("the five own fixtures", () => {
  const stored = JSON.parse(readFileSync(dir("", "base-drafts.json"), "utf8")) as Record<string, Record<string, unknown>>;
  const names = ["ubl-invoice", "ubl-invoice-no-order", "ubl-credit-note", "cii-invoice", "cii-credit-note"];

  it.each(names)("%s differs from the stored answer of the base only by added fields", (name) => {
    const draft = mapEInvoice(readEInvoiceXml(readFileSync(dir("", `${name}.xml`)))) as unknown as Record<string, unknown>;
    const base = stored[name];
    const { lines, ...rest } = draft;
    const { lines: baseLines, ...baseRest } = base;
    // Every field of the base is still there with its value; a new field may be added.
    expect(rest).toMatchObject(baseRest);
    expect(Object.keys(rest).sort()).toEqual([...Object.keys(baseRest), "allowanceTotalMinor", "chargeTotalMinor"].sort());
    expect(lines).toMatchObject(baseLines as object[]);
    for (const l of lines as Record<string, unknown>[]) {
      expect(Object.keys(l)).toContain("taxCategory");
    }
    expect((lines as unknown[]).length).toBe((baseLines as unknown[]).length);
  });
});
