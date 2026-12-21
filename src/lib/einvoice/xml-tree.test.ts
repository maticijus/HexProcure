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
    expect(readEInvoiceXml(Buffer.from(`\uFEFF${xml}`))).toMatchObject({ format: "UBL", root: "Invoice", tree: { ID: "1" } });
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

const CBC = "urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2";
const CAC = "urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2";
const EXT = "urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2";
const CII_RAM = "urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100";
const read = (text: string) => readEInvoiceXml(Buffer.from(text));
const names = (node: { name: string; children: unknown[] }): string[] => [
  node.name,
  ...(node.children as { name: string; children: unknown[] }[]).flatMap(names),
];

describe("readEInvoiceXml, namespaces and the node tree", () => {
  it("names every element by a canonical prefix, whatever prefix the file uses", () => {
    const result = read(`<q:Invoice xmlns:q="${NS}" xmlns:b="${CBC}" xmlns:a="${CAC}"><b:ID>7</b:ID><a:Party><b:Name>N</b:Name></a:Party></q:Invoice>`);
    expect(names(result.node)).toEqual(["ubl:Invoice", "cbc:ID", "cac:Party", "cbc:Name"]);
    expect(result.node.children[0]).toEqual({ name: "cbc:ID", attrs: {}, text: "7", children: [] });
    expect(result.foreign).toEqual({ count: 0, samples: [] });
  });

  it("reads two prefixes for one namespace the same", () => {
    const one = read(`<Invoice xmlns="${NS}" xmlns:x="${CBC}"><x:ID>7</x:ID></Invoice>`);
    const two = read(`<Invoice xmlns="${NS}" xmlns:cbc="${CBC}"><cbc:ID>7</cbc:ID></Invoice>`);
    const three = read(`<Invoice xmlns="${NS}"><ID xmlns="${CBC}">7</ID></Invoice>`);
    expect(two.node).toEqual(one.node);
    expect(three.node).toEqual(one.node);
    expect(two.tree).toEqual(one.tree);
  });

  it("honours a default namespace declared on a child, and one declared again lower down", () => {
    const result = read(`<Invoice xmlns="${NS}"><Party xmlns="${CAC}"><ID xmlns="${CBC}">1</ID><Name>x</Name></Party></Invoice>`);
    expect(names(result.node)).toEqual(["ubl:Invoice", "cac:Party", "cbc:ID", "cac:Name"]);
  });

  it("leaves out an element in a foreign namespace with everything below it, and counts it", () => {
    const xml = `<Invoice xmlns="${NS}" xmlns:cbc="${CBC}" xmlns:z="urn:example:z">
      <cbc:ID>1</cbc:ID>
      <z:Extra><cbc:ID>NOT-THE-NUMBER</cbc:ID><z:Deeper/></z:Extra>
      <cbc:Note>kept</cbc:Note>
    </Invoice>`;
    const result = read(xml);
    expect(names(result.node)).toEqual(["ubl:Invoice", "cbc:ID", "cbc:Note"]);
    expect(result.foreign).toEqual({ count: 1, samples: ["z:Extra"] });
    expect(result.tree).toEqual({ ID: "1", Note: "kept" });
  });

  it("counts an element of the other syntax and an element with no namespace as foreign", () => {
    const xml = `<Invoice xmlns="${NS}"><a:X xmlns:a="${CII_RAM}"/><Y xmlns=""/><b xmlns="urn:example:b"/></Invoice>`;
    expect(read(xml).foreign).toEqual({ count: 3, samples: ["a:X", "Y", "b"] });
  });

  it("reads a prefix bound again on a child as the new namespace", () => {
    const xml = `<Invoice xmlns="${NS}" xmlns:p="${CBC}"><p:ID>1</p:ID><p:Wrapper xmlns:p="urn:example:other"><p:ID>2</p:ID></p:Wrapper></Invoice>`;
    const result = read(xml);
    expect(names(result.node)).toEqual(["ubl:Invoice", "cbc:ID"]);
    expect(result.foreign.count).toBe(1);
  });

  it("keeps at most 10 sample names, each a plain name, and shows another as ?", () => {
    const foreign = Array.from({ length: 13 }, (_, i) => `<f${i} xmlns="urn:example:f"/>`).join("");
    const odd = `<_odd xmlns="urn:example:f"/><n${"x".repeat(90)} xmlns="urn:example:f"/><a:b.c-d_e xmlns:a="urn:example:f"/>`;
    const result = read(doc(odd + foreign));
    expect(result.foreign.count).toBe(16);
    expect(result.foreign.samples).toHaveLength(10);
    expect(result.foreign.samples.slice(0, 3)).toEqual(["?", "?", "a:b.c-d_e"]);
    for (const sample of result.foreign.samples) expect(sample === "?" || /^[A-Za-z][A-Za-z0-9:._-]{0,80}$/.test(sample)).toBe(true);
  });

  it("refuses an undeclared prefix as not well formed", () => {
    expect(rule(doc("<q:ID>1</q:ID>"))).toBe("NOT_WELL_FORMED");
    expect(rule(doc(`<cbc:ID xmlns:cbc="${CBC}"><x:Deep/></cbc:ID>`))).toBe("NOT_WELL_FORMED");
    expect(rule(doc(`<z:A xmlns:z="urn:example:z"><x:B/></z:A>`))).toBe("NOT_WELL_FORMED");
    expect(rule(`<q:Invoice xmlns="${NS}"/>`)).toBe("UNSUPPORTED_ROOT");
  });

  it("refuses a prefix declared with an empty value, a name with two colons and the xmlns prefix on an element", () => {
    expect(rule(doc('<a:b xmlns:a=""/>'))).toBe("NOT_WELL_FORMED");
    expect(rule(doc(`<a:b:c xmlns:a="${CBC}"/>`))).toBe("NOT_WELL_FORMED");
    expect(rule(doc(`<xmlns:b xmlns:xmlns="${CBC}"/>`))).toBe("NOT_WELL_FORMED");
  });

  it("keeps six attributes on the node, and no xmlns declaration", () => {
    const xml = `<Invoice xmlns="${NS}" xmlns:cbc="${CBC}" currencyID="X">
      <cbc:A currencyID="EUR" unitCode="C62" format="102" schemeID="0088" listID="L" mimeCode="image/png" filename="f" cbc:schemeID="no"/>
    </Invoice>`;
    const node = read(xml).node;
    expect(node.attrs).toEqual({ currencyID: "X" });
    expect(node.children[0].attrs).toEqual({ currencyID: "EUR", unitCode: "C62", format: "102", schemeID: "0088", listID: "L", mimeCode: "image/png" });
  });

  it("keeps the four attributes of today on the tree, as before", () => {
    const xml = `<Invoice xmlns="${NS}" xmlns:cbc="${CBC}"><cbc:A currencyID="EUR" unitCode="C62" format="102" schemeID="0088" listID="L" mimeCode="image/png">5</cbc:A></Invoice>`;
    expect(read(xml).tree).toEqual({ A: { "#text": "5", "@_currencyID": "EUR", "@_unitCode": "C62", "@_format": "102", "@_schemeID": "0088" } });
  });

  it("keeps the shape of the tree: repeats as arrays, listed names always, an empty element as an empty string", () => {
    const xml = `<Invoice xmlns="${NS}" xmlns:cbc="${CBC}" xmlns:cac="${CAC}"><cbc:ID>1</cbc:ID><cac:InvoiceLine><cbc:ID>a</cbc:ID></cac:InvoiceLine><cbc:Note>x</cbc:Note><cbc:Note>y</cbc:Note><cbc:Empty/></Invoice>`;
    expect(read(xml).tree).toEqual({ ID: "1", InvoiceLine: [{ ID: "a" }], Note: ["x", "y"], Empty: "" });
  });

  it("reads text with entities resolved, trimmed", () => {
    const result = read(`<Invoice xmlns="${NS}" xmlns:cbc="${CBC}"><cbc:Note> a &amp; b </cbc:Note></Invoice>`);
    expect(result.node.children[0].text).toBe("a & b");
  });

  it("keeps the order of the children", () => {
    const result = read(`<Invoice xmlns="${NS}" xmlns:cbc="${CBC}" xmlns:cac="${CAC}"><cbc:B/><cac:A/><cbc:B/><cbc:A/></Invoice>`);
    expect(result.node.children.map((c) => c.name)).toEqual(["cbc:B", "cac:A", "cbc:B", "cbc:A"]);
  });

  it("accepts the extension namespace of UBL and refuses nothing else on its own", () => {
    const result = read(`<Invoice xmlns="${NS}" xmlns:ext="${EXT}"><ext:UBLExtensions><ext:UBLExtension><ext:ExtensionContent><z:T xmlns:z="urn:example:z"/></ext:ExtensionContent></ext:UBLExtension></ext:UBLExtensions></Invoice>`);
    expect(names(result.node)).toEqual(["ubl:Invoice", "ext:UBLExtensions", "ext:UBLExtension", "ext:ExtensionContent"]);
    expect(result.foreign).toEqual({ count: 1, samples: ["z:T"] });
  });

  it("reads a CII document with its four namespaces", () => {
    const xml = `<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100" xmlns:ram="${CII_RAM}" xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100" xmlns:qdt="urn:un:unece:uncefact:data:standard:QualifiedDataType:100"><rsm:ExchangedDocument><ram:ID>9</ram:ID><ram:IssueDateTime><udt:DateTimeString format="102">20261101</udt:DateTimeString></ram:IssueDateTime></rsm:ExchangedDocument><x:Y xmlns:x="${CBC}"/></rsm:CrossIndustryInvoice>`;
    const result = read(xml);
    expect(result.format).toBe("CII");
    expect(names(result.node)).toEqual(["rsm:CrossIndustryInvoice", "rsm:ExchangedDocument", "ram:ID", "ram:IssueDateTime", "udt:DateTimeString"]);
    expect(result.foreign).toEqual({ count: 1, samples: ["x:Y"] });
  });

  it("reads an element named __proto__ or constructor into the tree as a plain key", () => {
    const result = read(`<Invoice xmlns="${NS}" xmlns:cbc="${CBC}"><cbc:__proto__>1</cbc:__proto__><cbc:constructor>2</cbc:constructor><cbc:ID>3</cbc:ID></Invoice>`);
    expect(Object.getPrototypeOf(result.tree)).toBe(Object.prototype);
    expect(Object.keys(result.tree)).toContain("ID");
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(names(result.node)).toContain("cbc:__proto__");
  });

  it("runs every guard before the parse, with the same rule as before, for the six attack files", () => {
    const expected: Record<string, EInvoiceRule> = {
      "doctype.xml": "DOCTYPE",
      "billion-laughs.xml": "DOCTYPE",
      "external-entity-file.xml": "DOCTYPE",
      "external-entity-url.xml": "DOCTYPE",
      "deep.xml": "TOO_DEEP",
      "attribute-flood.xml": "TOO_MANY_ATTRIBUTES",
    };
    for (const [file, wanted] of Object.entries(expected)) expect(rule(attack(file)), file).toBe(wanted);
  });

  it("reads 5000 foreign elements quickly and counts them", () => {
    const xml = doc('<f xmlns="urn:example:f"><g/></f>'.repeat(5000));
    const started = performance.now();
    const result = read(xml);
    expect(result.foreign.count).toBe(5000);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});
