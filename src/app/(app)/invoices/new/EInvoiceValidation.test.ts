import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ARTEFACT, type En16931Result } from "@/domain/en16931/result";
import { EInvoiceValidation } from "./EInvoiceValidation";

const result = (over: Partial<En16931Result>): En16931Result => ({
  artefact: ARTEFACT,
  syntax: "UBL",
  rulesRun: 12,
  failed: [],
  structure: { foreignNamespaceElements: 0, unreadElements: 0, unreadSamples: [] },
  ...over,
});

describe("EInvoiceValidation", () => {
  it("shows the counts, one row per failed rule and the fixed line", () => {
    const html = renderToStaticMarkup(
      createElement(EInvoiceValidation, {
        validation: result({ failed: [{ id: "BR-1", level: "fatal", sentence: "Needs a process.", count: 2, lines: [4, 9] }] }),
      }),
    );
    expect(html).toContain('data-testid="einvoice-validation"');
    expect(html).toContain("12 rules run");
    expect(html).toContain(`release ${ARTEFACT}`);
    expect(html).toContain("1 failed");
    expect(html).toContain("BR-1 (fatal): Needs a process.");
    expect(html).toContain("File lines: 4, 9");
    expect(html).toContain("does not stop the save");
    expect(html).not.toContain("Structure:");
  });

  it("renders every value as text, never as markup", () => {
    const html = renderToStaticMarkup(
      createElement(EInvoiceValidation, {
        validation: result({
          failed: [{ id: "<img src=x onerror=1>", level: "warning", sentence: "<script>alert(1)</script>", count: 1 }],
          structure: { foreignNamespaceElements: 2, unreadElements: 3, unreadSamples: ["<b>x</b>"] },
        }),
      }),
    );
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("Structure: 2 elements in another namespace, 3 elements not read.");
  });
});
