import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { EInvoiceRefusal, MAX_EINVOICE_BYTES, type EInvoiceRule } from "@/domain/einvoice";
import { assertXmlShape, readEInvoiceXml } from "./xml-tree";

const attack = (name: string) => readFileSync(new URL(`./__fixtures__/attacks/${name}`, import.meta.url));
const NS = "urn:oasis:names:specification:ubl:schema:xsd:Invoice-2";
const doc = (inner: string) => `<Invoice xmlns="${NS}">${inner}</Invoice>`;

const refusal = (input: string | Uint8Array): EInvoiceRefusal => {
  try {
    readEInvoiceXml(typeof input === "string" ? Buffer.from(input) : input);
  } catch (error) {
    if (error instanceof EInvoiceRefusal) return error;
    throw error;
  }
  throw new Error("expected a refusal");
};
const rule = (input: string | Uint8Array): EInvoiceRule => refusal(input).rule;
const shapeRule = (text: string) => {
  try {
    assertXmlShape(text);
    return null;
  } catch (error) {
    return (error as EInvoiceRefusal).rule;
  }
};

describe("readEInvoiceXml", () => {
  it("returns the format, the root and its tree", () => {
    const xml = `<?xml version="1.0" encoding="utf-8"?><!-- a > b --><a:Invoice other="x>y" xmlns:a='${NS}'><a:ID>1</a:ID></a:Invoice>`;
    expect(readEInvoiceXml(Buffer.from(`\uFEFF${xml}`))).toEqual({ format: "UBL", root: "Invoice", tree: { ID: "1" } });
  });

  it("refuses a DOCTYPE", () => {
    expect(rule(attack("doctype.xml"))).toBe("DOCTYPE");
    expect(rule(attack("billion-laughs.xml"))).toBe("DOCTYPE");
    expect(rule(doc("<!-- <!doctype x> -->"))).toBe("DOCTYPE");
  });

  it("refuses an entity declaration", () => {
    expect(rule(doc('<![CDATA[<!EnTiTy a "b">]]>'))).toBe("DOCTYPE");
  });

  it("refuses an external entity", () => {
    expect(rule(attack("external-entity-file.xml"))).toBe("DOCTYPE");
    expect(rule(attack("external-entity-url.xml"))).toBe("DOCTYPE");
  });

  it("refuses nesting deeper than 32", () => {
    expect(rule(attack("deep.xml"))).toBe("TOO_DEEP");
    const nest = (n: number, leaf = "x") => "<a>".repeat(n) + leaf + "</a>".repeat(n);
    expect(shapeRule(nest(32))).toBeNull();
    expect(shapeRule(nest(33))).toBe("TOO_DEEP");
    expect(shapeRule(nest(31, "<b/>"))).toBeNull();
    expect(shapeRule(nest(32, "<b/>"))).toBe("TOO_DEEP");
    expect(shapeRule(`<a><!-- ${"<a>".repeat(40)} --><![CDATA[${"<a>".repeat(40)}]]></a>`)).toBeNull();
    expect(shapeRule(`<a>${'<b x="/>" y=\'>\'/>'.repeat(40)}</a>`)).toBeNull();
    expect(shapeRule('<a x=">">'.repeat(33))).toBe("TOO_DEEP");
  });

  it("refuses a start tag with more than 32 attributes", () => {
    expect(rule(attack("attribute-flood.xml"))).toBe("TOO_MANY_ATTRIBUTES");
    const tag = (n: number) => `<a ${Array.from({ length: n }, (_, i) => `a${i}="=="`).join(" ")}/>`;
    expect(shapeRule(tag(32))).toBeNull();
    expect(shapeRule(tag(33))).toBe("TOO_MANY_ATTRIBUTES");
  });

  it("refuses more than 50000 elements", () => {
    expect(shapeRule(`<a>${"<b/>".repeat(49_999)}</a>`)).toBeNull();
    expect(rule(doc("<b/>".repeat(50_000)))).toBe("TOO_MANY_ELEMENTS");
  });

  it("refuses a processing instruction other than the XML declaration", () => {
    const declaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
    expect(readEInvoiceXml(Buffer.from(declaration + doc("<ID>1</ID>"))).tree).toEqual({ ID: "1" });
    for (const xml of [
      `<?pi a?>${doc("")}`,
      `${declaration}<?xml-stylesheet href="a"?>${doc("")}`,
      `<?xml-stylesheet href="a"?>${doc("")}`,
      doc("<?pi a?>"),
      `${doc("")}<?pi?>`,
      `<!-- c -->${declaration}${doc("")}`,
      `<?xml version="1.0"${" a='1'".repeat(60)}?>${doc("")}`,
      `<?xml version="?><!--"?>${doc("")}<?q -->?>`,
      doc(`<?p x="?><!--"?>${"<a>".repeat(40)}${"</a>".repeat(40)}<?q -->?>`),
      doc(`<?>${"<a>".repeat(40)}<?x?>`),
    ]) {
      expect(rule(xml)).toBe("PROCESSING_INSTRUCTION");
    }
  });

  it("refuses a start tag with more than 32 attributes without values", () => {
    expect(shapeRule(`<a${" a".repeat(33)}/>`)).toBe("TOO_MANY_ATTRIBUTES");
    expect(rule(doc(`<ID${" a".repeat(100)}>1</ID>`))).toBe("TOO_MANY_ATTRIBUTES");
    expect(shapeRule(`<a${' b="1"'.repeat(20)}${" a".repeat(13)}/>`)).toBe("TOO_MANY_ATTRIBUTES");
  });

  it("refuses a tag that is not a name, quoted attributes and a closing bracket", () => {
    const blob = " a".repeat(100);
    for (const text of [
      "<a b/>",
      `<a x=="${blob}"/>`,
      `<a "${blob}"/>`,
      `<a x="1" "${blob}"/>`,
      '<a x="1"y="2"/>',
      "<a x=1/>",
      `<a ${"= ".repeat(100)}/>`,
      `<a></a${blob}>`,
      `<a x="1${blob}`,
      "< a/>",
      "<a/ >",
    ]) {
      expect(shapeRule(text)).toBe("NOT_WELL_FORMED");
    }
    expect(shapeRule(`<a\n x = "1"\ty='>"'\r\n></a >`)).toBeNull();
  });

  it("refuses <! that opens neither a comment nor CDATA, which the parser reads as a tag", () => {
    for (const text of ["<a><!x></a>", "<a><![x]></a>", "<a><!></a>"]) expect(shapeRule(text)).toBe("NOT_WELL_FORMED");
    expect(shapeRule(`<a x="<!"><!-- <! --><![CDATA[<!]]></a>`)).toBeNull();
  });

  it("refuses more than 20000 entity references", () => {
    const references = (n: number) => doc(`<ID>${"&amp;".repeat(n)}</ID>`);
    expect(readEInvoiceXml(Buffer.from(references(20_000))).tree.ID).toHaveLength(20_000);
    const error = refusal(references(20_001));
    expect([error.rule, error.message]).toEqual(["NOT_WELL_FORMED", "The XML is not well formed."]);
  });

  it("refuses more than 5 MiB", () => {
    expect(rule(Buffer.alloc(MAX_EINVOICE_BYTES + 1, 32))).toBe("TOO_LARGE");
    expect(rule("")).toBe("EMPTY");
  });

  it("refuses text that is not UTF-8", () => {
    expect(rule(Buffer.from(doc("<ID>caf\u00e9</ID>"), "latin1"))).toBe("NOT_UTF8");
    expect(rule(`<?xml version="1.0" encoding="ISO-8859-1"?>${doc("")}`)).toBe("NOT_UTF8");
  });

  it("refuses a root that is not Invoice, CreditNote or CrossIndustryInvoice in the namespace of its standard", () => {
    expect(rule(`<Order xmlns="${NS}"/>`)).toBe("UNSUPPORTED_ROOT");
    expect(rule("<Invoice/>")).toBe("UNSUPPORTED_ROOT");
    expect(rule(`<CreditNote xmlns="${NS}"/>`)).toBe("UNSUPPORTED_ROOT");
    expect(rule(`<x:Invoice xmlns="${NS}"/>`)).toBe("UNSUPPORTED_ROOT");
    expect(rule("just text")).toBe("UNSUPPORTED_ROOT");
    expect(rule("<!-- open")).toBe("UNSUPPORTED_ROOT");
    expect(rule("<constructor/>")).toBe("UNSUPPORTED_ROOT");
  });

  it("refuses a document that is not well formed", () => {
    expect(rule(doc("<ID>1</Nope>"))).toBe("NOT_WELL_FORMED");
    expect(rule(doc('<ID a="1" a="2">1</ID>'))).toBe("NOT_WELL_FORMED");
    expect(rule(doc("") + doc(""))).toBe("NOT_WELL_FORMED");
  });

  it("a tag named __proto__ does not reach an object prototype", () => {
    expect(rule(doc("<__proto__><polluted>1</polluted></__proto__>"))).toBe("NOT_WELL_FORMED");
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("an error message never contains file content", () => {
    for (const input of [doc("<MARKER></Nope>"), "<MARKER/>", "<!DOCTYPE MARKER>", doc("<constructor>MARKER</constructor>")]) {
      const error = refusal(input);
      expect(`${error.message} ${error.field} ${JSON.stringify(error)} ${error.cause}`).not.toContain("MARKER");
    }
  });
});
