import { readFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { EInvoiceRefusal } from "@/domain/einvoice";
import {
  EInvoicePdfRefusal,
  KNOWN_EINVOICE_NAMES,
  MAX_PDF_BYTES,
  MAX_PDF_INFLATED_TOTAL_BYTES,
  MAX_PDF_OBJECT_STREAMS,
  MAX_PDF_OBJECTS,
  MAX_PDF_SCAN_BYTES,
  MAX_PDF_VALUES,
  MAX_PDF_XML_BYTES,
  PDF_REFUSALS,
  type EInvoicePdfRule,
} from "@/domain/einvoice-pdf";
import { extractEInvoiceXml, type PdfWork } from "./pdf-embedded";
import {
  addOverlappingStreams,
  catalogOf,
  concat,
  efStream,
  FREE,
  latin1,
  lit,
  PAGE,
  PAGES,
  PDF_FIXTURE_DIR,
  PdfBuilder,
  PNG_BYTES,
  pdfWithAttachments,
  stream,
  treeOf,
  writeClassic,
  writeObjects,
  XML_ATTACK_FILES,
  xmlFixture,
  zlibStored,
  zlibZeros,
  type AttachSpec,
  type XrefEntry,
} from "./pdf-fixture.test-support";
import { readEInvoiceXml } from "./xml-tree";

const CII = xmlFixture("cii-invoice.xml");
const CREDIT = xmlFixture("cii-credit-note.xml");
const fixture = (path: string) => new Uint8Array(readFileSync(join(PDF_FIXTURE_DIR, path)));
const one = (name: string, extra: Partial<AttachSpec> = {}): AttachSpec => ({
  name,
  data: CII,
  ...extra,
});
const MIB = 1024 * 1024;

type Attempt =
  | { ok: { name: string; xml: Uint8Array }; work: PdfWork }
  | { rule: EInvoicePdfRule; message: string; cause: unknown; work: PdfWork };
const newWork = (): PdfWork => ({ scanned: 0, values: 0, subsections: 0, decoded: 0, objectStreams: 0, text: 0 });
function attempt(bytes: Uint8Array): Attempt {
  const work = newWork();
  try {
    return { ok: extractEInvoiceXml(bytes, work), work };
  } catch (error) {
    if (!(error instanceof EInvoicePdfRefusal)) throw error;
    return { rule: error.rule as EInvoicePdfRule, message: error.message, cause: error.cause, work };
  }
}
/**
 * The reader adds a charge and then refuses, so the last charge may pass a cap. The largest one is a whole stream
 * of the file for the scanned bytes, a header of the most objects for the values, and for the decoded bytes the
 * predictor output of a stream that is itself within the cap.
 */
const bounded = (work: PdfWork) => {
  expect(work.scanned).toBeLessThanOrEqual(MAX_PDF_SCAN_BYTES + MAX_PDF_BYTES);
  expect(work.values).toBeLessThanOrEqual(MAX_PDF_VALUES + 2 * MAX_PDF_OBJECTS);
  expect(work.decoded).toBeLessThanOrEqual(2 * MAX_PDF_INFLATED_TOTAL_BYTES);
  expect(work.objectStreams).toBeLessThanOrEqual(MAX_PDF_OBJECT_STREAMS + 1);
};
const refusal = (bytes: Uint8Array): EInvoicePdfRule => {
  const result = attempt(bytes);
  if (!("rule" in result)) throw new Error("expected a refusal");
  bounded(result.work);
  expect(result.message).toBe(PDF_REFUSALS[result.rule]);
  // a refusal the reader raised on purpose has no cause; an unexpected error behind it fails the test here
  expect(result.cause).toBeUndefined();
  return result.rule;
};
const read = (bytes: Uint8Array) => {
  const result = attempt(bytes);
  if (!("ok" in result)) throw new Error(`expected a read, got ${result.rule}`);
  return result.ok;
};
/** Entries 0..count-1 of a cross-reference stream: free unless named. */
const entries = (count: number, set: Record<number, XrefEntry>): XrefEntry[] =>
  Array.from({ length: count }, (_, n) => set[n] ?? FREE);

describe("extractEInvoiceXml, the cases of the table", () => {
  it("Not a PDF (%PDF- is not at byte 0)", () => {
    expect(refusal(CII)).toBe("PDF_NOT_A_PDF");
    expect(refusal(new Uint8Array(0))).toBe("PDF_NOT_A_PDF");
    expect(refusal(concat(latin1("\n"), pdfWithAttachments([one("factur-x.xml")])))).toBe("PDF_NOT_A_PDF");
  });

  it("More than 10 MiB", () => {
    expect(refusal(concat(latin1("%PDF-"), new Uint8Array(MAX_PDF_BYTES + 1 - 5)))).toBe("PDF_TOO_LARGE");
  });

  it("Encryption (an /Encrypt key in any trailer or cross-reference stream)", () => {
    expect(refusal(fixture("attacks/encrypt.pdf"))).toBe("PDF_ENCRYPTED");
    const b = writeObjects([one("factur-x.xml")]);
    b.xrefStream(
      9,
      entries(10, {
        1: { type: 1, f2: b.offsets.get(1)!, f3: 0 },
        9: { type: 1, f2: b.position, f3: 0 },
      }),
      "/Root 1 0 R /Encrypt 4 0 R",
    );
    expect(refusal(b.toBytes())).toBe("PDF_ENCRYPTED");
  });

  it("Classic cross-reference table", () => {
    const result = read(fixture("cii-classic.pdf"));
    expect(result.name).toBe("factur-x.xml");
    expect(Buffer.from(result.xml).equals(Buffer.from(CII))).toBe(true);
  });

  it("Cross-reference stream, hybrid file with /XRefStm", () => {
    expect(Buffer.from(read(fixture("cii-xref-stream.pdf")).xml).equals(Buffer.from(CII))).toBe(true);
    // hybrid: a classic table that hides the compressed objects as free, and an /XRefStm that defines them
    const spec = one("factur-x.xml");
    const b = new PdfBuilder();
    b.obj(10, efStream(CII));
    const index = b.objStream(8, [
      { num: 1, body: catalogOf([spec], {}) },
      { num: 2, body: PAGES },
      { num: 3, body: PAGE },
      { num: 4, body: treeOf([spec]) },
      {
        num: 11,
        body: `<< /Type /Filespec /F ${lit("factur-x.xml")} /UF ${lit("factur-x.xml")} /EF << /F 10 0 R >> >>`,
      },
    ]);
    const set: Record<number, XrefEntry> = {};
    for (const [num, i] of index) set[num] = { type: 2, f2: 8, f3: i };
    const xs = b.xrefStream(9, entries(12, set), "/Root 1 0 R");
    b.classicXref([8, 10], "/Root 1 0 R", {
      free: [0, 1, 2, 3, 4, 11],
      xrefStm: xs,
      size: 12,
    });
    expect(read(b.toBytes()).name).toBe("factur-x.xml");
  });

  it("Cross-reference stream with another filter than FlateDecode is refused, PDF_UNSUPPORTED", () => {
    const b = writeObjects([one("factur-x.xml")]);
    b.xrefStream(9, entries(10, {}), "/Root 1 0 R", { filter: "/LZWDecode" });
    expect(refusal(b.toBytes())).toBe("PDF_UNSUPPORTED");
  });

  it("Compressed object streams", () => {
    expect(read(fixture("cii-xref-stream.pdf")).name).toBe("factur-x.xml");
  });

  it("Compressed object streams: at most 64 object streams opened, over that PDF_LIMIT", () => {
    const build = (count: number) => {
      const b = new PdfBuilder();
      const spec = one("factur-x.xml");
      b.obj(1, catalogOf([spec], { af: false }))
        .obj(2, PAGES)
        .obj(3, PAGE);
      b.obj(4, `<< /Kids [${Array.from({ length: count }, (_, i) => `${100 + i} 0 R`).join(" ")}] >>`);
      b.obj(10, efStream(CII));
      const set: Record<number, XrefEntry> = {};
      for (let i = 0; i < count; i++) {
        const body = i === 0 ? `<< /Names [${lit("factur-x.xml")} 11 0 R] >>` : "<< /Names [] >>";
        b.objStream(200 + i, [{ num: 100 + i, body }]);
        set[100 + i] = { type: 2, f2: 200 + i, f3: 0 };
        set[200 + i] = { type: 1, f2: b.offsets.get(200 + i)!, f3: 0 };
      }
      for (const n of [1, 2, 3, 4, 10]) set[n] = { type: 1, f2: b.offsets.get(n)!, f3: 0 };
      b.obj(11, `<< /F ${lit("factur-x.xml")} /UF ${lit("factur-x.xml")} /EF << /F 10 0 R >> >>`);
      set[11] = { type: 1, f2: b.offsets.get(11)!, f3: 0 };
      set[400] = { type: 1, f2: b.position, f3: 0 };
      b.xrefStream(400, entries(401, set), "/Root 1 0 R");
      return b.toBytes();
    };
    expect(read(build(64)).name).toBe("factur-x.xml");
    expect(refusal(build(65))).toBe("PDF_LIMIT");
  });

  it("Incremental updates (/Prev chain): followed newest first, the newest definition of an object wins", () => {
    expect(Buffer.from(read(fixture("cii-incremental.pdf")).xml).equals(Buffer.from(CREDIT))).toBe(true);
    const { b, xref } = writeClassic([one("factur-x.xml")]);
    b.classicXref([], "/Root 1 0 R", { prev: xref, free: [11], size: 12 });
    expect(refusal(b.toBytes())).toBe("PDF_NO_EINVOICE");
  });

  it("Incremental updates: at most 32 sections, over that PDF_LIMIT", () => {
    const build = (sections: number) => {
      const { b, xref } = writeClassic([one("factur-x.xml")]);
      let prev = xref;
      for (let i = 1; i < sections; i++) prev = b.classicXref([10], "/Root 1 0 R", { prev, size: 12 });
      return b.toBytes();
    };
    expect(read(build(32)).name).toBe("factur-x.xml");
    expect(refusal(build(33))).toBe("PDF_LIMIT");
  });

  it("Incremental updates: a /Prev loop is refused, PDF_DAMAGED", () => {
    expect(refusal(fixture("attacks/prev-loop.pdf"))).toBe("PDF_DAMAGED");
  });

  it("Broken offsets, missing endobj, a length that lies", () => {
    const files = [one("factur-x.xml")];
    const wrongOffset = writeObjects(files);
    wrongOffset.offsets.set(10, wrongOffset.offsets.get(10)! + 7);
    wrongOffset.classicXref([...wrongOffset.offsets.keys()], "/Root 1 0 R", {
      free: [0],
    });
    expect(refusal(wrongOffset.toBytes())).toBe("PDF_DAMAGED");

    const noEndobj = new PdfBuilder();
    noEndobj.obj(1, catalogOf(files, {})).obj(2, PAGES).obj(3, PAGE).obj(4, treeOf(files));
    noEndobj.offsets.set(10, noEndobj.position);
    noEndobj.raw("10 0 obj\n").raw(efStream(CII)).raw("\n");
    noEndobj.obj(11, `<< /F ${lit("factur-x.xml")} /UF ${lit("factur-x.xml")} /EF << /F 10 0 R >> >>`);
    noEndobj.classicXref([...noEndobj.offsets.keys()], "/Root 1 0 R", {
      free: [0],
    });
    expect(refusal(noEndobj.toBytes())).toBe("PDF_DAMAGED");

    const shortLength = new PdfBuilder();
    shortLength.obj(1, catalogOf(files, {})).obj(2, PAGES).obj(3, PAGE).obj(4, treeOf(files));
    shortLength.obj(10, stream("/Type /EmbeddedFile", CII, 10));
    shortLength.obj(11, `<< /F ${lit("factur-x.xml")} /UF ${lit("factur-x.xml")} /EF << /F 10 0 R >> >>`);
    shortLength.classicXref([...shortLength.offsets.keys()], "/Root 1 0 R", {
      free: [0],
    });
    expect(refusal(shortLength.toBytes())).toBe("PDF_DAMAGED");

    expect(refusal(fixture("attacks/stream-length-beyond.pdf"))).toBe("PDF_DAMAGED");
    expect(refusal(fixture("attacks/truncated.pdf"))).toBe("PDF_DAMAGED");
  });

  it("A stream whose /Length is an indirect reference is read", () => {
    const files = [one("factur-x.xml")];
    const b = new PdfBuilder();
    b.obj(1, catalogOf(files, {})).obj(2, PAGES).obj(3, PAGE).obj(4, treeOf(files));
    b.obj(10, stream("/Type /EmbeddedFile", CII, "30 0 R"));
    b.obj(11, `<< /F ${lit("factur-x.xml")} /UF ${lit("factur-x.xml")} /EF << /F 10 0 R >> >>`);
    b.obj(30, String(CII.length));
    b.classicXref([...b.offsets.keys()], "/Root 1 0 R", { free: [0] });
    expect(Buffer.from(read(b.toBytes()).xml).equals(Buffer.from(CII))).toBe(true);
  });

  describe("More than 50,000 objects, a dictionary nested deeper than 16, a reference chain longer than 16, a name tree deeper than 8 or wider than 256 nodes, more than 32 embedded files", () => {
    it("more than 50,000 objects", () => {
      expect(refusal(fixture("attacks/objects-60000.pdf"))).toBe("PDF_LIMIT");
    });

    it("a dictionary nested deeper than 16", () => {
      const dicts = (n: number) =>
        pdfWithAttachments([one("factur-x.xml")], {
          catalogExtra: `/Deep ${"<< /D ".repeat(n)}null${" >>".repeat(n)}`,
        });
      expect(read(dicts(15)).name).toBe("factur-x.xml");
      expect(refusal(dicts(16))).toBe("PDF_LIMIT");
      expect(refusal(fixture("attacks/nested-40.pdf"))).toBe("PDF_LIMIT");
      const nest = (n: number) =>
        pdfWithAttachments([one("factur-x.xml")], {
          catalogExtra: `/Deep ${"[".repeat(n)}${"]".repeat(n)}`,
        });
      expect(read(nest(15)).name).toBe("factur-x.xml");
      expect(refusal(nest(16))).toBe("PDF_LIMIT");
      expect(
        refusal(
          pdfWithAttachments([one("factur-x.xml")], {
            catalogExtra: `/Deep ${"[".repeat(100_000)}`,
          }),
        ),
      ).toBe("PDF_LIMIT");
    });

    const chained = (hops: number, loop = false) => {
      const spec = one("factur-x.xml");
      const b = new PdfBuilder();
      b.obj(1, catalogOf([spec], { tree: false }).replace(">>", "/Names 40 0 R >>"))
        .obj(2, PAGES)
        .obj(3, PAGE);
      b.obj(4, treeOf([spec])).obj(10, efStream(CII));
      b.obj(11, `<< /F ${lit("factur-x.xml")} /UF ${lit("factur-x.xml")} /EF << /F 10 0 R >> >>`);
      for (let i = 0; i < hops; i++) b.obj(40 + i, `${loop && i === hops - 1 ? 40 : 41 + i} 0 R`);
      if (!loop) b.obj(40 + hops, "<< /EmbeddedFiles 4 0 R >>");
      b.classicXref([...b.offsets.keys()], "/Root 1 0 R", { free: [0] });
      return b.toBytes();
    };
    it("a reference chain longer than 16", () => {
      expect(read(chained(16)).name).toBe("factur-x.xml");
      expect(refusal(chained(17))).toBe("PDF_LIMIT");
      expect(refusal(chained(5, true))).toBe("PDF_DAMAGED");
    });

    const tree = (shape: (b: PdfBuilder) => string) => {
      const spec = one("factur-x.xml");
      const b = new PdfBuilder();
      b.obj(1, catalogOf([spec], { af: false }))
        .obj(2, PAGES)
        .obj(3, PAGE)
        .obj(10, efStream(CII));
      b.obj(11, `<< /F ${lit("factur-x.xml")} /UF ${lit("factur-x.xml")} /EF << /F 10 0 R >> >>`);
      b.obj(4, shape(b));
      b.classicXref([...b.offsets.keys()], "/Root 1 0 R", { free: [0] });
      return b.toBytes();
    };
    // the root is depth 1; node 99+d sits at depth d and the node at depth `levels` holds the file
    const deep = (levels: number) => (b: PdfBuilder) => {
      for (let d = 2; d <= levels; d++) {
        b.obj(99 + d, d === levels ? `<< /Names [${lit("factur-x.xml")} 11 0 R] >>` : `<< /Kids [${100 + d} 0 R] >>`);
      }
      return "<< /Kids [101 0 R] >>";
    };
    it("a name tree deeper than 8", () => {
      expect(read(tree(deep(8))).name).toBe("factur-x.xml");
      expect(refusal(tree(deep(9)))).toBe("PDF_LIMIT");
    });

    it("a name tree wider than 256 nodes", () => {
      const wide = (kids: number) => (b: PdfBuilder) => {
        for (let i = 0; i < kids; i++)
          b.obj(100 + i, i === 0 ? `<< /Names [${lit("factur-x.xml")} 11 0 R] >>` : "<< /Names [] >>");
        return `<< /Kids [${Array.from({ length: kids }, (_, i) => `${100 + i} 0 R`).join(" ")}] >>`;
      };
      expect(read(tree(wide(255))).name).toBe("factur-x.xml");
      expect(refusal(tree(wide(300)))).toBe("PDF_LIMIT");
    });

    it("more than 32 embedded files", () => {
      const many = (n: number) =>
        pdfWithAttachments(Array.from({ length: n }, (_, i) => one(`other${i}.xml`, { data: new Uint8Array(4) })));
      expect(refusal(many(32))).toBe("PDF_NO_EINVOICE");
      expect(refusal(many(33))).toBe("PDF_LIMIT");
    });
  });

  it("Embedded file stream with no filter or FlateDecode", () => {
    expect(
      Buffer.from(read(pdfWithAttachments([one("factur-x.xml", { encoding: "none" })])).xml).equals(Buffer.from(CII)),
    ).toBe(true);
    const real = {
      filter: "/FlateDecode",
      bytes: new Uint8Array(deflateSync(CII)),
    };
    expect(
      Buffer.from(read(pdfWithAttachments([one("factur-x.xml", { encoding: real })])).xml).equals(Buffer.from(CII)),
    ).toBe(true);
    const single = {
      filter: "[/FlateDecode]",
      bytes: new Uint8Array(deflateSync(CII)),
    };
    expect(read(pdfWithAttachments([one("factur-x.xml", { encoding: single })])).name).toBe("factur-x.xml");
  });

  it("Embedded file stream: inflate stops at 5 MiB for the XML", () => {
    const zeros = (n: number) =>
      pdfWithAttachments([
        one("factur-x.xml", {
          encoding: { filter: "/FlateDecode", bytes: zlibZeros(n) },
        }),
      ]);
    expect(read(zeros(MAX_PDF_XML_BYTES)).xml.length).toBe(MAX_PDF_XML_BYTES);
    expect(refusal(zeros(MAX_PDF_XML_BYTES + 1))).toBe("PDF_LIMIT");
    expect(
      refusal(
        pdfWithAttachments([
          one("factur-x.xml", {
            encoding: "none",
            data: new Uint8Array(MAX_PDF_XML_BYTES + 1),
          }),
        ]),
      ),
    ).toBe("PDF_LIMIT");
  });

  it("Embedded file stream: inflate stops at 200 times the compressed size of a stream", () => {
    const bytes = new Uint8Array(deflateSync(new Uint8Array(2 * MIB)));
    expect(bytes.length * 200).toBeLessThan(2 * MIB);
    expect(refusal(pdfWithAttachments([one("factur-x.xml", { encoding: { filter: "/FlateDecode", bytes } })]))).toBe(
      "PDF_LIMIT",
    );
  });

  it("Embedded file stream: inflate stops at 16 MiB for all streams of one file together", () => {
    const build = (padding: number) => {
      const spec = one("factur-x.xml", {
        encoding: {
          filter: "/FlateDecode",
          bytes: zlibZeros(MAX_PDF_XML_BYTES),
        },
      });
      const b = new PdfBuilder();
      b.obj(10, efStream(CII, spec.encoding));
      const members = [
        { num: 1, body: catalogOf([spec], { af: false }) },
        { num: 2, body: PAGES },
        { num: 3, body: PAGE },
        { num: 4, body: treeOf([spec]) },
        {
          num: 11,
          body: `<< /F ${lit("factur-x.xml")} /UF ${lit("factur-x.xml")} /EF << /F 10 0 R >> >>`,
        },
      ];
      let header = "";
      let bodies = "";
      for (const m of members) {
        header += `${m.num} ${bodies.length} `;
        bodies += `${m.body}\n`;
      }
      const payload = latin1(header + bodies + " ".repeat(padding));
      b.obj(
        8,
        stream(
          `/Type /ObjStm /N ${members.length} /First ${header.length} /Filter /FlateDecode`,
          new Uint8Array(deflateSync(payload)),
        ),
      );
      const set: Record<number, XrefEntry> = {
        8: { type: 1, f2: b.offsets.get(8)!, f3: 0 },
        10: { type: 1, f2: b.offsets.get(10)!, f3: 0 },
      };
      members.forEach((m, i) => (set[m.num] = { type: 2, f2: 8, f3: i }));
      set[9] = { type: 1, f2: b.position, f3: 0 };
      b.xrefStream(9, entries(12, set), "/Root 1 0 R");
      return b.toBytes();
    };
    expect(read(build(10 * MIB)).xml.length).toBe(MAX_PDF_XML_BYTES);
    expect(refusal(build(12 * MIB))).toBe("PDF_LIMIT");
  });

  it("Embedded file stream: the inflate bomb is refused before it is decoded", () => {
    const bomb = fixture("attacks/inflate-bomb.pdf");
    const result = attempt(bomb);
    expect("rule" in result && result.rule).toBe("PDF_LIMIT");
    // the inflate stops at its cap: nothing of the bomb is counted as decoded
    expect(result.work.decoded).toBeLessThan(MAX_PDF_XML_BYTES);
  });

  it("Embedded file stream: a bomb of 200 MiB inflated stops at the cap", () => {
    const bomb = pdfWithAttachments([
      one("factur-x.xml", { encoding: { filter: "/FlateDecode", bytes: zlibZeros(200 * MIB) } }),
    ]);
    const result = attempt(bomb);
    expect("rule" in result && result.rule).toBe("PDF_LIMIT");
    // the inflate stops at its cap: nothing of the bomb is counted as decoded
    expect(result.work.decoded).toBeLessThan(MAX_PDF_XML_BYTES);
  });

  it("Embedded file stream with another filter or a filter chain", () => {
    expect(refusal(fixture("attacks/filter-chain.pdf"))).toBe("PDF_UNSUPPORTED");
    expect(
      refusal(
        pdfWithAttachments([
          one("factur-x.xml", {
            encoding: { filter: "/LZWDecode", bytes: CII },
          }),
        ]),
      ),
    ).toBe("PDF_UNSUPPORTED");
    expect(
      refusal(
        pdfWithAttachments([
          one("factur-x.xml", {
            encoding: { filter: "/ASCIIHexDecode", bytes: latin1("00>") },
          }),
        ]),
      ),
    ).toBe("PDF_UNSUPPORTED");
  });

  describe("One attachment named factur-x.xml, zugferd-invoice.xml or xrechnung.xml", () => {
    it("takes each of the three names and hands the XML on unchanged", () => {
      for (const [path, name] of [
        ["cii-classic.pdf", "factur-x.xml"],
        ["name-zugferd.pdf", "zugferd-invoice.xml"],
        ["name-xrechnung.pdf", "xrechnung.xml"],
      ] as const) {
        const result = read(fixture(path));
        expect(result.name).toBe(name);
        expect(Buffer.from(result.xml).equals(Buffer.from(CII))).toBe(true);
      }
    });

    it("compares without case", () => {
      expect(read(pdfWithAttachments([one("FACTUR-X.XML")])).name).toBe("factur-x.xml");
      expect(read(pdfWithAttachments([one("XRechnung.xml")])).name).toBe("xrechnung.xml");
    });

    it("reads /UF first, then /F", () => {
      expect(read(pdfWithAttachments([one("factur-x.xml", { keys: "UF" })])).name).toBe("factur-x.xml");
      expect(read(pdfWithAttachments([one("factur-x.xml", { keys: "F" })])).name).toBe("factur-x.xml");
      const spec = one("factur-x.xml");
      const b = writeObjects([spec]);
      b.obj(11, `<< /F ${lit("other.xml")} /UF ${lit("factur-x.xml")} /EF << /F 10 0 R >> >>`);
      b.classicXref([...b.offsets.keys()], "/Root 1 0 R", { free: [0] });
      expect(read(b.toBytes()).name).toBe("factur-x.xml");
      const c = writeObjects([spec]);
      c.obj(11, `<< /F ${lit("factur-x.xml")} /UF ${lit("other.xml")} /EF << /F 10 0 R >> >>`);
      c.classicXref([...c.offsets.keys()], "/Root 1 0 R", { free: [0] });
      expect(refusal(c.toBytes())).toBe("PDF_NO_EINVOICE");
    });

    it("passes over a /UF that is not a string and takes /F", () => {
      for (const uf of ["5", "/factur-x.xml", "[(other.xml)]", "<< >>"]) {
        const b = writeObjects([one("factur-x.xml")]);
        b.obj(11, `<< /F ${lit("factur-x.xml")} /UF ${uf} /EF << /F 10 0 R >> >>`);
        b.classicXref([...b.offsets.keys()], "/Root 1 0 R", { free: [0] });
        expect(read(b.toBytes()).name, uf).toBe("factur-x.xml");
      }
    });

    it("decodes a hex string, an escape and UTF-16BE, and matches the whole name only", () => {
      const hex = (s: string) => `<${Buffer.from(s, "latin1").toString("hex")}>`;
      const utf16 = `<FEFF${Buffer.from("factur-x.xml", "utf16le").swap16().toString("hex")}>`;
      for (const nameRaw of [hex("factur-x.xml"), "(factur\\055x.xml)", utf16]) {
        expect(read(pdfWithAttachments([one("x", { nameRaw })])).name).toBe("factur-x.xml");
      }
      for (const name of [
        "dir/factur-x.xml",
        "xfactur-x.xml",
        "factur-x.xml ",
        "factur-x.xml\0",
        "factur-x.xml.bak",
        "factur-x",
      ]) {
        expect(refusal(pdfWithAttachments([one(name)]))).toBe("PDF_NO_EINVOICE");
      }
    });

    it("finds the file through the EmbeddedFiles name tree alone, through /AF alone, and counts a file in both once", () => {
      expect(read(pdfWithAttachments([one("factur-x.xml")], { af: false })).name).toBe("factur-x.xml");
      expect(read(pdfWithAttachments([one("factur-x.xml")], { tree: false })).name).toBe("factur-x.xml");
      expect(read(pdfWithAttachments([one("factur-x.xml")])).name).toBe("factur-x.xml");
    });
  });

  it("Two or more attachments with a known name", () => {
    expect(refusal(fixture("attacks/two-known-names.pdf"))).toBe("PDF_SEVERAL_EINVOICES");
  });

  it("Attachments, none with a known name (also an XML file under another name)", () => {
    expect(refusal(fixture("attacks/unknown-name.pdf"))).toBe("PDF_NO_EINVOICE");
    expect(attempt(fixture("attacks/unknown-name.pdf"))).toMatchObject({
      message: PDF_REFUSALS.PDF_NO_EINVOICE,
    });
  });

  it("No attachment at all", () => {
    expect(refusal(fixture("attacks/no-attachment.pdf"))).toBe("PDF_NO_EINVOICE");
  });

  it("ZUGFeRD-invoice.xml of version 1", () => {
    expect(refusal(pdfWithAttachments([one("ZUGFeRD-invoice.xml")]))).toBe("PDF_NO_EINVOICE");
  });

  it("Other attachments beside the invoice XML (PDF, image)", () => {
    const result = read(fixture("with-png.pdf"));
    expect(result.name).toBe("factur-x.xml");
    expect(Buffer.from(result.xml).equals(Buffer.from(CII))).toBe(true);
    // the other attachment is never opened: its stream cannot be decoded
    const broken = pdfWithAttachments([
      {
        name: "logo.png",
        data: PNG_BYTES,
        encoding: { filter: "/LZWDecode", bytes: PNG_BYTES },
      },
      one("factur-x.xml"),
    ]);
    expect(read(broken).name).toBe("factur-x.xml");
  });

  describe("The XML inside has a DOCTYPE, an entity declaration, a processing instruction or breaks a shape limit", () => {
    it.each(XML_ATTACK_FILES)("%s is handed on and refused by the XML path as its bare twin is", (file) => {
      const wrapped = read(fixture(`attacks/xml-${file.replace(/\.xml$/, "")}.pdf`));
      const bare = xmlFixture(`attacks/${file}`);
      expect(Buffer.from(wrapped.xml).equals(Buffer.from(bare))).toBe(true);
      const rule = (bytes: Uint8Array) => {
        try {
          readEInvoiceXml(bytes);
        } catch (error) {
          if (error instanceof EInvoiceRefusal) return error.rule;
          throw error;
        }
        return "none";
      };
      expect(rule(wrapped.xml)).not.toBe("none");
      expect(rule(wrapped.xml)).toBe(rule(bare));
    });
  });

  it("XMP metadata marker, page content, fonts, scripts and forms are not read", () => {
    const spec = one("factur-x.xml");
    const b = new PdfBuilder();
    b.obj(1, catalogOf([spec], { catalogExtra: "/Metadata 50 0 R /AcroForm 51 0 R" }));
    b.obj(2, PAGES)
      .obj(3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 53 0 R >>")
      .obj(4, treeOf([spec]));
    b.obj(10, efStream(CII)).obj(11, `<< /F ${lit("factur-x.xml")} /UF ${lit("factur-x.xml")} /EF << /F 10 0 R >> >>`);
    b.obj(50, stream("/Type /Metadata /Filter /LZWDecode", latin1("not xmp")));
    b.obj(51, "<< /Fields [ (broken ");
    b.obj(53, stream("/Filter /DCTDecode", latin1("junk")));
    b.classicXref([...b.offsets.keys()], "/Root 1 0 R", { free: [0] });
    expect(read(b.toBytes()).name).toBe("factur-x.xml");
  });
});

describe("hostile input", () => {
  const attacks: Array<[string, EInvoicePdfRule]> = [
    ["inflate-bomb", "PDF_LIMIT"],
    ["prev-loop", "PDF_DAMAGED"],
    ["name-tree-self", "PDF_DAMAGED"],
    ["stream-length-beyond", "PDF_DAMAGED"],
    ["objects-60000", "PDF_LIMIT"],
    ["nested-40", "PDF_LIMIT"],
    ["two-known-names", "PDF_SEVERAL_EINVOICES"],
    ["unknown-name", "PDF_NO_EINVOICE"],
    ["encrypt", "PDF_ENCRYPTED"],
    ["filter-chain", "PDF_UNSUPPORTED"],
    ["no-attachment", "PDF_NO_EINVOICE"],
    ["truncated", "PDF_DAMAGED"],
  ];
  it.each(attacks)("attacks/%s.pdf is refused with %s within the caps", (name, rule) => {
    expect(refusal(fixture(`attacks/${name}.pdf`))).toBe(rule);
  });

  it("a deterministic set of mutants is read under a known name or refused with a rule, never another error", () => {
    let seed = 12345;
    const next = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff);
    for (const path of ["cii-classic.pdf", "cii-xref-stream.pdf", "cii-incremental.pdf"]) {
      const good = fixture(path);
      for (let i = 0; i < 300; i++) {
        const mutant = good.slice();
        for (let k = 0; k < 1 + (next() % 3); k++) mutant[next() % mutant.length] = next() % 256;
        const result = attempt(mutant);
        bounded(result.work);
        if ("ok" in result) expect(KNOWN_EINVOICE_NAMES).toContain(result.ok.name);
        else expect(result.cause, `${path} mutant ${i}`).toBeUndefined();
      }
    }
  });

  describe("the time of a refusal cannot be stretched by a file that repeats work", () => {
    const spec = one("factur-x.xml");
    const base = () => {
      const b = new PdfBuilder();
      b.obj(1, catalogOf([spec], { af: false })).obj(2, PAGES).obj(3, PAGE);
      return b;
    };
    const kids = (n: number) => Array.from({ length: n }, (_, i) => `${100 + i} 0 R`).join(" ");

    it("255 name tree kids that are one object stream member with a 90,000 value array", () => {
      const b = base();
      b.obj(4, `<< /Kids [${kids(255)}] >>`);
      const nums = Array.from({ length: 255 }, (_, i) => 100 + i);
      const header = `${nums.map((n) => `${n} 0`).join(" ")} `;
      const body = `<< /J [${"0 ".repeat(90_000)}] >>`;
      b.obj(8, stream(`/Type /ObjStm /N 255 /First ${header.length} /Filter /FlateDecode`, zlibStored(latin1(header + body))));
      const set: Record<number, XrefEntry> = { 8: { type: 1, f2: b.offsets.get(8)!, f3: 0 } };
      for (const n of [1, 2, 3, 4]) set[n] = { type: 1, f2: b.offsets.get(n)!, f3: 0 };
      nums.forEach((n, i) => (set[n] = { type: 2, f2: 8, f3: i }));
      set[400] = { type: 1, f2: b.position, f3: 0 };
      b.xrefStream(400, entries(401, set), "/Root 1 0 R");
      expect(refusal(b.toBytes())).toBe("PDF_LIMIT");
    });

    it("a file near 10 MiB made of large name tree nodes", () => {
      const b = base();
      b.obj(4, `<< /Kids [${kids(255)}] >>`);
      for (let i = 0; i < 255; i++) b.obj(100 + i, `<< /J [${"0 ".repeat(19_000)}] >>`);
      b.classicXref([...b.offsets.keys()], "/Root 1 0 R", { free: [0] });
      const bytes = b.toBytes();
      expect(bytes.length).toBeGreaterThan(9 * MIB);
      expect(bytes.length).toBeLessThan(MAX_PDF_BYTES);
      expect(refusal(bytes)).toBe("PDF_LIMIT");
    });

    it("a classic table with a million empty subsections", () => {
      const b = base();
      b.obj(4, treeOf([spec]));
      const at = b.position;
      b.raw(`xref\n${"0 0\n".repeat(1_000_000)}trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${at}\n%%EOF\n`);
      expect(refusal(b.toBytes())).toBe("PDF_LIMIT");
    });
  });

  it("reads the same bytes whatever the starting offset of a view", () => {
    const whole = fixture("cii-classic.pdf");
    const view = new Uint8Array(concat(latin1("xx"), whole).buffer, 2);
    expect(read(view).name).toBe("factur-x.xml");
  });
});

describe("an error the reader does not raise on purpose", () => {
  it("is refused PDF_DAMAGED and carries that error as the cause, so a test can tell it from a refusal on purpose", () => {
    class Boom extends Uint8Array {
      override subarray(): never {
        throw new TypeError("probe");
      }
    }
    const result = attempt(new Boom(fixture("cii-classic.pdf")));
    if (!("rule" in result)) throw new Error("expected a refusal");
    expect(result.rule).toBe("PDF_DAMAGED");
    expect(result.message).toBe(PDF_REFUSALS.PDF_DAMAGED);
    expect(result.cause).toBeInstanceOf(TypeError);
    expect((result.cause as Error).message).toBe("probe");
  });
});

describe("a reference cycle through object streams is refused by the in-progress set, not by a stack overflow", () => {
  const spec = one("factur-x.xml");
  const filespec11 = `<< /Type /Filespec /F ${lit("factur-x.xml")} /UF ${lit("factur-x.xml")} /EF << /F 10 0 R >> >>`;
  /** The members, header and First of an object stream. */
  const packed = (members: Array<{ num: number; body: string }>) => {
    let header = "";
    let bodies = "";
    for (const m of members) {
      header += `${m.num} ${bodies.length} `;
      bodies += `${m.body}\n`;
    }
    return { first: header.length, data: zlibStored(latin1(header + bodies)) };
  };
  const invoiceMembers = [
    { num: 1, body: catalogOf([spec], {}) },
    { num: 2, body: PAGES },
    { num: 3, body: PAGE },
    { num: 4, body: treeOf([spec]) },
    { num: 11, body: filespec11 },
  ];
  /** Object stream 8 holds the invoice objects and member 12; `dict` gives its dictionary from the packed data. */
  const oneStream = (member12: string, dict: (p: { first: number; data: Uint8Array }) => Uint8Array) => {
    const b = new PdfBuilder();
    b.obj(10, efStream(CII));
    const p = packed([...invoiceMembers, { num: 12, body: member12 }]);
    b.obj(8, dict(p));
    const set: Record<number, XrefEntry> = {
      8: { type: 1, f2: b.offsets.get(8)!, f3: 0 },
      10: { type: 1, f2: b.offsets.get(10)!, f3: 0 },
    };
    [1, 2, 3, 4, 11, 12].forEach((num, i) => (set[num] = { type: 2, f2: 8, f3: i }));
    set[9] = { type: 1, f2: b.position, f3: 0 };
    b.xrefStream(9, entries(13, set), "/Root 1 0 R");
    return b.toBytes();
  };

  it("an object stream whose /DecodeParms is a member of the same stream", () => {
    const bytes = oneStream("<< >>", (p) =>
      stream(`/Type /ObjStm /N 6 /First ${p.first} /Filter /FlateDecode /DecodeParms 12 0 R`, p.data),
    );
    expect(refusal(bytes)).toBe("PDF_DAMAGED");
  });

  it("an object stream whose /Filter is a member of the same stream", () => {
    const bytes = oneStream("/FlateDecode", (p) => stream(`/Type /ObjStm /N 6 /First ${p.first} /Filter 12 0 R`, p.data));
    expect(refusal(bytes)).toBe("PDF_DAMAGED");
  });

  it("an object stream whose /Length is a member of the same stream", () => {
    const bytes = oneStream("0", (p) =>
      stream(`/Type /ObjStm /N 6 /First ${p.first} /Filter /FlateDecode`, p.data, "12 0 R"),
    );
    expect(refusal(bytes)).toBe("PDF_DAMAGED");
  });

  it("two object streams whose /Length is each a member of the other", () => {
    const b = new PdfBuilder();
    b.obj(10, efStream(CII));
    const p8 = packed([...invoiceMembers, { num: 13, body: "0" }]);
    const p7 = packed([{ num: 12, body: "0" }]);
    b.obj(8, stream(`/Type /ObjStm /N 6 /First ${p8.first} /Filter /FlateDecode`, p8.data, "12 0 R"));
    b.obj(7, stream(`/Type /ObjStm /N 1 /First ${p7.first} /Filter /FlateDecode`, p7.data, "13 0 R"));
    const set: Record<number, XrefEntry> = {
      7: { type: 1, f2: b.offsets.get(7)!, f3: 0 },
      8: { type: 1, f2: b.offsets.get(8)!, f3: 0 },
      10: { type: 1, f2: b.offsets.get(10)!, f3: 0 },
      12: { type: 2, f2: 7, f3: 0 },
    };
    [1, 2, 3, 4, 11, 13].forEach((num, i) => (set[num] = { type: 2, f2: 8, f3: i }));
    set[9] = { type: 1, f2: b.position, f3: 0 };
    b.xrefStream(9, entries(14, set), "/Root 1 0 R");
    expect(refusal(b.toBytes())).toBe("PDF_DAMAGED");
  });

  it("a cross-reference stream whose /Filter is an indirect reference (values there must be direct)", () => {
    const b = writeObjects([spec]);
    b.obj(12, "/FlateDecode");
    b.xrefStream(9, entries(13, Object.fromEntries([...b.offsets].map(([n, o]) => [n, { type: 1, f2: o, f3: 0 }]))), "/Root 1 0 R", {
      filter: "12 0 R",
    });
    expect(refusal(b.toBytes())).toBe("PDF_DAMAGED");
  });
});

describe("the memory of a refusal is bounded, not only its time", () => {
  const xrefFor = (b: PdfBuilder, plain: number[], packedIn: Record<number, number>) => {
    const set: Record<number, XrefEntry> = {};
    for (const n of plain) set[n] = { type: 1, f2: b.offsets.get(n)!, f3: 0 };
    for (const [n, stm] of Object.entries(packedIn)) set[Number(n)] = { type: 2, f2: stm, f3: 0 };
    const top = Math.max(...plain, ...Object.keys(packedIn).map(Number)) + 1;
    set[top] = { type: 1, f2: b.position, f3: 0 };
    b.xrefStream(top, entries(top + 1, set), "/Root 1 0 R");
    return b.toBytes();
  };
  /** The catalog as the one member of a deflated object stream, so a few kB of file inflate to megabytes. */
  const catalogInObjStream = (catalog: string) => {
    const b = new PdfBuilder();
    const header = "1 0 ";
    const data = deflateSync(Buffer.from(header + catalog, "latin1"), { level: 9 });
    b.obj(8, stream(`/Type /ObjStm /N 1 /First ${header.length} /Filter /FlateDecode`, data));
    return xrefFor(b, [8], { 1: 8 });
  };
  it("380 names of 40 KiB in an object stream (a file of about 17 kB) are read within the caps", () => {
    const bytes = catalogInObjStream(`<< /Type /Catalog /X [${` /${"B".repeat(40 * 1024)}`.repeat(380)}] >>`);
    expect(bytes.length).toBeLessThan(20_000);
    const result = attempt(bytes);
    expect("rule" in result && result.rule).toBe("PDF_NO_EINVOICE");
    expect("rule" in result && result.cause).toBeUndefined();
    bounded(result.work);
    expect(result.work.values).toBeLessThan(1_000);
    // every name went through the flat string helper: a string built one character at a time costs about 29 heap bytes per byte
    expect(result.work.text).toBeGreaterThan(380 * 40 * 1024);
  });

  it("500,000 empty dictionaries in an object stream (a file of about 2.4 kB) are refused PDF_LIMIT at the values cap", () => {
    const bytes = catalogInObjStream(`<< /Type /Catalog /X [${"<<>>".repeat(500_000)}] >>`);
    expect(bytes.length).toBeLessThan(5_000);
    const result = attempt(bytes);
    expect("rule" in result && result.rule).toBe("PDF_LIMIT");
    expect(result.work.values).toBe(MAX_PDF_VALUES + 1);
  });

  it("64 unfiltered object streams with a PNG predictor, nested inside each other in a 10 MB file, are refused PDF_LIMIT before the decoded total passes its cap by more than one stream", () => {
    const count = 64;
    const S = (k: number) => 500 + k;
    const X = (k: number) => 100 + k;
    const b = new PdfBuilder();
    b.obj(1, "<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles 4 0 R >> >>").obj(2, PAGES).obj(3, PAGE);
    b.obj(4, `<< /Kids [${Array.from({ length: count }, (_, k) => `${X(k)} 0 R`).join(" ")}] >>`);
    // built from the inside out: stream k holds one member and, after it, the whole of stream k+1
    const tail = latin1("\nendstream\nendobj\n");
    const heads: Uint8Array[] = [];
    const pads: number[] = [];
    let inner = 10_000_000;
    for (let k = count - 1; k >= 0; k--) {
      const member = latin1(`${X(k)} 0 << >> `);
      const used = 1 + member.length + inner;
      const pad = (64 - ((used - 1) % 64)) % 64;
      const length = used + pad;
      const parms = `/Predictor 10 /Colors 32 /BitsPerComponent 16 /Columns ${(length - 1) / 64}`;
      const open = latin1(
        `${S(k)} 0 obj\n<< /Type /ObjStm /N 1 /First ${`${X(k)} 0 `.length} /Length ${length} /DecodeParms << ${parms} >> >>\nstream\n`,
      );
      heads[k] = concat(open, Uint8Array.of(0), member);
      pads[k] = pad;
      inner = open.length + length + tail.length;
    }
    const set: Record<number, XrefEntry> = {};
    for (const n of [1, 2, 3, 4]) set[n] = { type: 1, f2: b.offsets.get(n)!, f3: 0 };
    for (let k = 0; k < count; k++) {
      set[S(k)] = { type: 1, f2: b.position, f3: 0 };
      set[X(k)] = { type: 2, f2: S(k), f3: 0 };
      b.raw(heads[k]);
    }
    b.raw(new Uint8Array(10_000_000).fill(0x20));
    for (let k = count - 1; k >= 0; k--) b.raw(concat(new Uint8Array(pads[k]).fill(0x20), tail));
    set[600] = { type: 1, f2: b.position, f3: 0 };
    b.xrefStream(600, entries(601, set), "/Root 1 0 R");
    const bytes = b.toBytes();
    expect(bytes.length).toBeGreaterThan(10_000_000);
    expect(bytes.length).toBeLessThanOrEqual(MAX_PDF_BYTES);
    const result = attempt(bytes);
    expect("rule" in result && result.rule).toBe("PDF_LIMIT");
    // the output of a predictor is charged as well: the total passes the cap by one stream at most
    expect(result.work.decoded).toBeLessThanOrEqual(MAX_PDF_INFLATED_TOTAL_BYTES + bytes.length);
  });
});

describe("two file specifications with different known names on the same stream", () => {
  const build = (inTree: string, inAf: string) => {
    const b = new PdfBuilder();
    b.obj(1, "<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles 4 0 R >> /AF [12 0 R] >>").obj(2, PAGES).obj(3, PAGE);
    b.obj(4, `<< /Names [${lit(inTree)} 11 0 R] >>`);
    b.obj(10, efStream(CII));
    b.obj(11, `<< /Type /Filespec /F ${lit(inTree)} /UF ${lit(inTree)} /EF << /F 10 0 R >> >>`);
    b.obj(12, `<< /Type /Filespec /F ${lit(inAf)} /UF ${lit(inAf)} /EF << /F 10 0 R >> >>`);
    b.classicXref([1, 2, 3, 4, 10, 11, 12], "/Root 1 0 R", { free: [0] });
    return b.toBytes();
  };
  it("take the name that comes first in the fixed order factur-x.xml, zugferd-invoice.xml, xrechnung.xml, whatever the order in the file", () => {
    expect(read(build("factur-x.xml", "xrechnung.xml")).name).toBe("factur-x.xml");
    expect(read(build("xrechnung.xml", "factur-x.xml")).name).toBe("factur-x.xml");
    expect(read(build("xrechnung.xml", "zugferd-invoice.xml")).name).toBe("zugferd-invoice.xml");
    expect(read(build("zugferd-invoice.xml", "xrechnung.xml")).name).toBe("zugferd-invoice.xml");
  });
});

describe("a cross-reference stream with a predictor that is not a PNG predictor", () => {
  it("/Predictor 2 (TIFF) is refused, PDF_UNSUPPORTED", () => {
    const b = writeObjects([one("factur-x.xml")]);
    const set = Object.fromEntries([...b.offsets].map(([n, o]) => [n, { type: 1, f2: o, f3: 0 } as XrefEntry]));
    b.xrefStream(9, entries(12, set), "/Root 1 0 R", { extra: "/DecodeParms << /Predictor 2 /Columns 7 >>" });
    expect(refusal(b.toBytes())).toBe("PDF_UNSUPPORTED");
  });
});

describe("a #xx escape in a name", () => {
  it("is decoded in a key and in a value: an escaped /Encrypt key is refused, an escaped /FlateDecode is read", () => {
    const b = writeObjects([one("factur-x.xml")]);
    b.classicXref([...b.offsets.keys()], "/Root 1 0 R", { free: [0], extra: "/#45ncrypt << >>" });
    expect(refusal(b.toBytes())).toBe("PDF_ENCRYPTED");
    const escaped = pdfWithAttachments([one("factur-x.xml", { encoding: { filter: "/Flate#44ecode", bytes: zlibStored(CII) } })]);
    expect(Buffer.from(read(escaped).xml).equals(Buffer.from(CII))).toBe(true);
  });
});

describe("an object stream header is charged before it is read", () => {
  it("64 object streams of 50,000 pairs are refused PDF_LIMIT at the first header, which is never scanned", () => {
    const work = newWork();
    expect(() => extractEInvoiceXml(fixture("attacks/object-stream-pairs.pdf"), work)).toThrow(PDF_REFUSALS.PDF_LIMIT);
    expect(work.values).toBeGreaterThan(MAX_PDF_VALUES);
    expect(work.scanned).toBeLessThan(10_000);
    // one header alone inflates to about 200,000 bytes: the charge comes before the inflate too
    expect(work.decoded).toBeLessThan(10_000);
  });
});

describe("work is charged when it starts, not by what comes out of it", () => {
  const S = (k: number) => 500 + k;
  const X = (k: number) => 100 + k;
  const treeOver = (kids: number[]) => {
    const b = new PdfBuilder();
    b.obj(1, catalogOf([one("factur-x.xml")], { af: false })).obj(2, PAGES).obj(3, PAGE);
    return b.obj(4, `<< /Kids [${kids.map((n) => `${n} 0 R`).join(" ")}] >>`);
  };
  const finish = (b: PdfBuilder, packed: Record<number, number>, prev?: number) => {
    const set: Record<number, XrefEntry> = { 900: { type: 1, f2: b.position, f3: 0 } };
    for (const [n, at] of b.offsets) set[n] = { type: 1, f2: at, f3: 0 };
    for (const [n, stm] of Object.entries(packed)) set[Number(n)] = { type: 2, f2: stm, f3: 0 };
    b.xrefStream(900, entries(901, set), "/Root 1 0 R", { prev });
    return b.toBytes();
  };
  const limited = (bytes: Uint8Array): PdfWork => {
    const result = attempt(bytes);
    expect("rule" in result ? result.rule : "read").toBe("PDF_LIMIT");
    return result.work;
  };

  it("64 object streams that overlap in the file are refused PDF_LIMIT once their compressed bytes pass the scan cap", () => {
    const ks = Array.from({ length: MAX_PDF_OBJECT_STREAMS }, (_, k) => k);
    const b = treeOver(ks.map(X));
    addOverlappingStreams(
      b,
      ks.map((k) => ({
        num: S(k),
        dict: () => "/Type /ObjStm /N 1 /First 6 /Filter /FlateDecode",
        data: zlibStored(latin1(`${X(k)} 0 << >>`)),
      })),
      300_000,
    );
    const work = limited(finish(b, Object.fromEntries(ks.map((k) => [X(k), S(k)]))));
    expect(work.scanned).toBeGreaterThan(MAX_PDF_SCAN_BYTES);
    expect(work.decoded).toBeLessThan(100_000);
  });

  it("the stream that passes the scan cap is refused before it is inflated: PDF_LIMIT, although its bytes are damaged", () => {
    const b = treeOver([0, 1, 2].map(X));
    addOverlappingStreams(
      b,
      [0, 1, 2].map((k) => ({
        num: S(k),
        dict: () => "/Type /ObjStm /N 1 /First 6 /Filter /FlateDecode",
        data: k < 2 ? zlibStored(latin1(`${X(k)} 0 << >>`)) : latin1("not deflate"),
      })),
      6_000_000,
    );
    expect(limited(finish(b, { [X(0)]: S(0), [X(1)]: S(1), [X(2)]: S(2) })).objectStreams).toBe(3);
  });

  it("31 cross-reference streams that overlap in the file are refused PDF_LIMIT by the same charge", () => {
    const b = treeOver([]);
    const ks = Array.from({ length: 31 }, (_, k) => k);
    addOverlappingStreams(
      b,
      ks.map((k) => ({
        num: S(k),
        dict: (offsets) =>
          `/Type /XRef /Size 901 /W [1 4 2] /Index [0 0] /Filter /FlateDecode${k + 1 < ks.length ? ` /Prev ${offsets[k + 1]}` : ""}`,
        data: zlibStored(new Uint8Array(0)),
      })),
      600_000,
    );
    const work = limited(finish(b, {}, b.offsets.get(S(0))));
    expect(work.scanned).toBeGreaterThan(MAX_PDF_SCAN_BYTES);
  });

  it.each(["Filter", "Length"])("140 object streams that each need the next one for their /%s are refused PDF_LIMIT at the 65th", (key) => {
    const count = 140;
    const F = (k: number) => 300 + k;
    const b = treeOver([X(0)]);
    const packed: Record<number, number> = {};
    // member F(k) of stream k is the /Filter or the /Length of stream k-1
    let length = 0;
    for (let k = 0; k < count; k++) {
      const head = `${X(k)} 0 ${F(k)} 6 `;
      const data = zlibStored(latin1(`${head}<< >> ${key === "Filter" ? "/FlateDecode" : length} `));
      const next = k + 1 < count ? `${F(k + 1)} 0 R` : null;
      const dict = `/Type /ObjStm /N 2 /First ${head.length} /Filter ${key === "Filter" && next ? next : "/FlateDecode"}`;
      b.obj(S(k), stream(dict, data, key === "Length" && next ? next : data.length));
      length = data.length;
      packed[X(k)] = packed[F(k)] = S(k);
    }
    const work = limited(finish(b, packed));
    expect(work.objectStreams).toBe(MAX_PDF_OBJECT_STREAMS + 1);
    // counted on the way in: the refusal comes before one of them is decoded, so only the cross-reference stream was
    expect(work.decoded).toBe(901 * 7);
  });

  it("254 name tree nodes that share one /Names array are refused PDF_LIMIT once the array has been walked too often", () => {
    const ks = Array.from({ length: 254 }, (_, k) => k);
    const b = treeOver(ks.map(X));
    b.obj(5, `[${"null ".repeat(96_000)}]`);
    for (const k of ks) b.obj(X(k), "<< /Names 5 0 R >>");
    expect(limited(finish(b, {})).scanned).toBeGreaterThan(MAX_PDF_SCAN_BYTES);
  });
});
