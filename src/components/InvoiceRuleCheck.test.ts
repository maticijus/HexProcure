import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { InvoiceRuleCheck } from "./InvoiceRuleCheck";

type Props = Parameters<typeof InvoiceRuleCheck>[0];

const stored = (failed: NonNullable<Props["einvoiceCheck"]>["failed"], rulesRun = 40): NonNullable<Props["einvoiceCheck"]> => ({
  v: 1, artefact: "1.3.17", syntax: "UBL", container: "XML", rulesRun, failed, structure: { foreignNamespaceElements: 0, unreadElements: 0 },
  source: { filename: "invoice.xml", uploadedBy: "Fiona Finance", uploadedAt: new Date("2026-12-20T10:30:00.000Z") },
});
const ruleCheck = (results: NonNullable<Props["ruleCheck"]>["results"], blocked = false): Props["ruleCheck"] => ({
  ruleSet: { id: "s", templateKey: "eu", templateVersion: 1 }, blocked, results,
});
const render = (props: Partial<Props>) =>
  renderToStaticMarkup(createElement(InvoiceRuleCheck, { ruleCheck: null, einvoiceCheck: null, ruleFields: {}, ...props }));
const count = (html: string, needle: string) => html.split(needle).length - 1;

describe("InvoiceRuleCheck", () => {
  it("shows nothing without a rule set result or a stored file check", () => {
    expect(render({})).toBe("");
    expect(render({ ruleCheck: ruleCheck([]) })).toBe("");
  });

  it("shows one row, with both tags, for a fact that fails in both sources", () => {
    const html = render({
      ruleCheck: ruleCheck([{ key: "eu.stated_tax", level: "WARN", label: "Tax matches the lines" }]),
      einvoiceCheck: stored([{ id: "BR-CO-14", level: "fatal", count: 1 }]),
      ruleFields: { "eu.stated_tax": ["invoice.statedTaxMinor"] },
    });
    expect(count(html, 'data-testid="rule-check-eu.stated_tax"')).toBe(1);
    expect(count(html, "einvoice-row-")).toBe(0);
    expect(html).toContain("Rule set");
    expect(html).toContain("File check");
    expect(html).toContain("BR-CO-14");
  });

  it("shows a file row of its own for a finding no rule set row takes, with the id when the table has no sentence", () => {
    const html = render({ einvoiceCheck: stored([{ id: "BR-02", level: "fatal", count: 1, lines: [4] }, { id: "BR-X", level: "warning", count: 1, sentence: "A sentence." }]) });
    expect(html).toContain('data-testid="einvoice-row-BR-02"');
    expect(html).toContain('data-testid="einvoice-row-BR-X"');
    expect(html).toContain("A sentence.");
    expect(html).toContain("Fatal");
    expect(html).toContain("Warning");
    expect(html).not.toContain("Approval is blocked");
  });

  it("the file part always shows its count line, also when no rule failed, and says it does not block approval", () => {
    const html = render({ einvoiceCheck: stored([], 223) });
    expect(html).toContain('data-testid="rule-check"');
    expect(html).toContain('data-testid="einvoice-check"');
    expect(html).toContain("223 rules run, release 1.3.17 of the rule files, 0 rules failed.");
    expect(html).toContain("The file check does not block approval.");
  });

  it("keeps the blocked line and the disclaimer of the rule set only when a rule set result exists", () => {
    const withRules = render({ ruleCheck: ruleCheck([{ key: "k", level: "BLOCK", label: "L" }], true), einvoiceCheck: stored([]) });
    expect(withRules).toContain("Approval is blocked until");
    expect(withRules).toContain("not tax or legal advice");
    const fileOnly = render({ einvoiceCheck: stored([]) });
    expect(fileOnly).not.toContain("not tax or legal advice");
  });

  it("renders text from the rule set as text", () => {
    const html = render({ ruleCheck: ruleCheck([{ key: "k", level: "WARN", label: "<b>x</b>" }]) });
    expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
  });

  it("names the file the result comes from: file name as text, uploader and upload time", () => {
    const base = stored([]);
    const html = render({ einvoiceCheck: { ...base, source: { filename: "<i>a</i>.xml", uploadedBy: "Fiona Finance", uploadedAt: new Date("2026-12-20T10:30:00.000Z") } } });
    expect(html).toContain("&lt;i&gt;a&lt;/i&gt;.xml");
    expect(html).toContain("Fiona Finance");
    expect(html).toContain("20 Dec 2026");
    expect(html).toContain("Result of the file");
    const unknown = render({ einvoiceCheck: { ...base, source: { filename: "a.xml", uploadedBy: null, uploadedAt: new Date("2026-12-20T10:30:00.000Z") } } });
    expect(unknown).toContain("a.xml");
    expect(unknown).not.toContain("null");
  });
});
