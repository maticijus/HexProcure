// A minimal PDF writer for tests, and the script that builds every committed PDF fixture.
// Output is deterministic: no dates, no random ids, and zlib streams are written as stored
// blocks (or as a hand made block for repeated zeros), so no zlib version can change a byte.
// Rebuild the committed files with:  PDF_FIXTURES_WRITE=1 npx vitest run src/lib/einvoice/pdf-fixtures
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const FIXTURE_DIR = join(dirname(fileURLToPath(import.meta.url)), "__fixtures__");
export const PDF_FIXTURE_DIR = join(FIXTURE_DIR, "pdf");

export const latin1 = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);
export const concat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
const be = (value: number, width: number): Uint8Array => {
  const out = new Uint8Array(width);
  for (let i = width - 1, v = value; i >= 0; i--, v = Math.floor(v / 256)) out[i] = v & 255;
  return out;
};
export const lit = (s: string): string => `(${s.replace(/[\\()]/g, "\\$&")})`;

function adler32(data: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (const x of data) {
    a = (a + x) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

/** A zlib stream made of stored blocks. */
export function zlibStored(data: Uint8Array): Uint8Array {
  const parts: Uint8Array[] = [Uint8Array.of(0x78, 0x01)];
  let pos = 0;
  do {
    const len = Math.min(65535, data.length - pos);
    const last = pos + len >= data.length ? 1 : 0;
    parts.push(Uint8Array.of(last, len & 255, len >> 8, ~len & 255, (~len >> 8) & 255), data.subarray(pos, pos + len));
    pos += len;
  } while (pos < data.length);
  parts.push(be(adler32(data), 4));
  return concat(...parts);
}

const LENGTH_BASE = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258,
];
const LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];

class BitWriter {
  private out: number[] = [];
  private cur = 0;
  private count = 0;
  bits(value: number, n: number): void {
    for (let i = 0; i < n; i++) {
      this.cur |= ((value >> i) & 1) << this.count;
      if (++this.count === 8) {
        this.out.push(this.cur);
        this.cur = 0;
        this.count = 0;
      }
    }
  }
  code(value: number, n: number): void {
    for (let i = n - 1; i >= 0; i--) this.bits((value >> i) & 1, 1);
  }
  finish(): Uint8Array {
    if (this.count) this.out.push(this.cur);
    return Uint8Array.from(this.out);
  }
}

/** A zlib stream (fixed Huffman block) that inflates to n zero bytes. About 13 bits per 258 bytes. */
export function zlibZeros(n: number): Uint8Array {
  const w = new BitWriter();
  w.bits(1, 1);
  w.bits(1, 2);
  let remaining = n;
  const literal = () => w.code(0x30, 8);
  if (remaining > 0) {
    literal();
    remaining--;
  }
  while (remaining > 0) {
    const len = Math.min(258, remaining);
    if (len < 3) {
      literal();
      remaining--;
      continue;
    }
    let idx = LENGTH_BASE.length - 1;
    while (LENGTH_BASE[idx] > len) idx--;
    const sym = 257 + idx;
    if (sym <= 279) w.code(sym - 256, 7);
    else w.code(0xc0 + (sym - 280), 8);
    w.bits(len - LENGTH_BASE[idx], LENGTH_EXTRA[idx]);
    w.code(0, 5);
    remaining -= len;
  }
  w.code(0, 7);
  return concat(Uint8Array.of(0x78, 0x01), w.finish(), be((((n % 65521) << 16) | 1) >>> 0, 4));
}

/** `<< dict /Length n >> stream ... endstream` as the body of an object. */
export function stream(dict: string, data: Uint8Array, length: number | string = data.length): Uint8Array {
  return concat(latin1(`<< ${dict} /Length ${length} >>\nstream\n`), data, latin1("\nendstream"));
}

export interface XrefEntry {
  type: 0 | 1 | 2;
  f2: number;
  f3: number;
}
export const FREE: XrefEntry = { type: 0, f2: 0, f3: 0 };

export class PdfBuilder {
  private parts: Uint8Array[] = [];
  private size = 0;
  readonly offsets = new Map<number, number>();
  lastXref = -1;

  constructor(version = "1.7") {
    this.raw(`%PDF-${version}\n`);
    this.raw(Uint8Array.of(0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a));
  }
  raw(data: string | Uint8Array): this {
    const bytes = typeof data === "string" ? latin1(data) : data;
    this.parts.push(bytes);
    this.size += bytes.length;
    return this;
  }
  get position(): number {
    return this.size;
  }
  obj(num: number, body: string | Uint8Array): this {
    this.offsets.set(num, this.size);
    return this.raw(`${num} 0 obj\n`).raw(body).raw("\nendobj\n");
  }
  /** A classic table with one entry per listed object (and per free number), one subsection per run. */
  classicXref(
    nums: number[],
    root: string,
    opts: {
      prev?: number | "self";
      free?: number[];
      xrefStm?: number;
      extra?: string;
      size?: number;
    } = {},
  ): number {
    const rows = new Map<number, string>();
    for (const num of nums) rows.set(num, `${String(this.offsets.get(num) ?? 0).padStart(10, "0")} 00000 n \n`);
    for (const num of opts.free ?? []) rows.set(num, `0000000000 ${num === 0 ? "65535" : "00001"} f \n`);
    const sorted = [...rows.keys()].sort((a, b) => a - b);
    const at = this.size;
    let text = "xref\n";
    for (let i = 0; i < sorted.length;) {
      let j = i;
      while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
      text += `${sorted[i]} ${j - i + 1}\n`;
      for (let k = i; k <= j; k++) text += rows.get(sorted[k]);
      i = j + 1;
    }
    const size = opts.size ?? Math.max(...this.offsets.keys(), ...(opts.free ?? [0])) + 1;
    const prev = opts.prev === undefined ? "" : ` /Prev ${opts.prev === "self" ? at : opts.prev}`;
    const hybrid = opts.xrefStm === undefined ? "" : ` /XRefStm ${opts.xrefStm}`;
    text += `trailer\n<< /Size ${size} ${root}${prev}${hybrid} ${opts.extra ?? ""} >>\nstartxref\n${at}\n%%EOF\n`;
    this.raw(text);
    this.lastXref = at;
    return at;
  }
  /** A cross-reference stream (W [1 4 2]). `index` gives [first, count] pairs; default is 0..entries.length-1. */
  xrefStream(
    num: number,
    entries: XrefEntry[],
    root: string,
    opts: {
      index?: Array<[number, number]>;
      predictor?: boolean;
      size?: number;
      prev?: number;
      extra?: string;
      encode?: (data: Uint8Array) => Uint8Array;
      filter?: string;
    } = {},
  ): number {
    const at = this.size;
    const rows = entries.map((e) => concat(Uint8Array.of(e.type), be(e.f2, 4), be(e.f3, 2)));
    let data: Uint8Array;
    if (opts.predictor) {
      let previous: Uint8Array = new Uint8Array(7);
      data = concat(
        ...rows.map((row) => {
          const out = concat(
            Uint8Array.of(2),
            row.map((b, i) => (b - previous[i]) & 255),
          );
          previous = row;
          return out;
        }),
      );
    } else data = concat(...rows);
    const encoded = (opts.encode ?? zlibStored)(data);
    const index = opts.index ?? [[0, entries.length]];
    const parms = opts.predictor ? " /DecodeParms << /Predictor 12 /Columns 7 >>" : "";
    const dict =
      `/Type /XRef /Size ${opts.size ?? entries.length} /W [1 4 2] /Index [${index.map((p) => p.join(" ")).join(" ")}] ` +
      `/Filter ${opts.filter ?? "/FlateDecode"}${parms} ${root}${opts.prev === undefined ? "" : ` /Prev ${opts.prev}`} ${opts.extra ?? ""}`;
    this.offsets.set(num, at);
    this.raw(`${num} 0 obj\n`).raw(stream(dict, encoded)).raw("\nendobj\n");
    this.raw(`startxref\n${at}\n%%EOF\n`);
    this.lastXref = at;
    return at;
  }
  /** An object stream holding the listed objects; returns the index of each member. */
  objStream(num: number, members: Array<{ num: number; body: string }>, extra = ""): Map<number, number> {
    let header = "";
    let bodies = "";
    members.forEach((m) => {
      header += `${m.num} ${bodies.length} `;
      bodies += `${m.body}\n`;
    });
    const first = header.length;
    this.obj(
      num,
      stream(
        `/Type /ObjStm /N ${members.length} /First ${first} /Filter /FlateDecode ${extra}`,
        zlibStored(latin1(header + bodies)),
      ),
    );
    return new Map(members.map((m, i) => [m.num, i]));
  }
  toBytes(): Uint8Array {
    return concat(...this.parts);
  }
}

export interface AttachSpec {
  name: string;
  data: Uint8Array;
  encoding?: "flate" | "none" | { filter: string; bytes: Uint8Array };
  keys?: "UF+F" | "UF" | "F";
  /** The raw PDF string syntax for /UF and /F when it must not be a plain literal. */
  nameRaw?: string;
}
export interface PdfOptions {
  layout?: "classic" | "objstm";
  tree?: boolean;
  af?: boolean;
  catalogExtra?: string;
}

export const efStream = (data: Uint8Array, encoding: AttachSpec["encoding"] = "flate"): Uint8Array =>
  encoding === "flate"
    ? stream("/Type /EmbeddedFile /Subtype /text#2Fxml /Filter /FlateDecode", zlibStored(data))
    : encoding === "none"
      ? stream("/Type /EmbeddedFile /Subtype /text#2Fxml", data)
      : stream(`/Type /EmbeddedFile /Filter ${encoding.filter}`, encoding.bytes);

export const filespec = (spec: AttachSpec, stream: number): string => {
  const keys = spec.keys ?? "UF+F";
  const text = spec.nameRaw ?? lit(spec.name);
  const names = `${keys === "UF" ? "" : `/F ${text} `}${keys === "F" ? "" : `/UF ${text} `}`;
  return `<< /Type /Filespec ${names}/EF << /F ${stream} 0 R /UF ${stream} 0 R >> /AFRelationship /Data >>`;
};
export const catalogOf = (files: AttachSpec[], o: PdfOptions): string => {
  const specs = files.map((_, i) => `${11 + 2 * i} 0 R`);
  const names = o.tree === false ? "" : "/Names << /EmbeddedFiles 4 0 R >> ";
  const af = o.af === false || files.length === 0 ? "" : `/AF [${specs.join(" ")}] `;
  return `<< /Type /Catalog /Pages 2 0 R ${names}${af}${o.catalogExtra ?? ""} >>`;
};
export const treeOf = (files: AttachSpec[]): string =>
  `<< /Names [${files.map((f, i) => `${lit(f.name)} ${11 + 2 * i} 0 R`).join(" ")}] >>`;
export const PAGES = "<< /Type /Pages /Kids [3 0 R] /Count 1 >>";
export const PAGE = "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>";

/** Writes the objects of a base file (no table yet). */
export function writeObjects(files: AttachSpec[], o: PdfOptions = {}): PdfBuilder {
  const b = new PdfBuilder();
  b.obj(1, catalogOf(files, o)).obj(2, PAGES).obj(3, PAGE).obj(4, treeOf(files));
  files.forEach((f, i) => b.obj(10 + 2 * i, efStream(f.data, f.encoding)).obj(11 + 2 * i, filespec(f, 10 + 2 * i)));
  return b;
}

/** Writes the whole base file with a classic table and returns the builder and the xref offset. */
export function writeClassic(files: AttachSpec[], o: PdfOptions = {}): { b: PdfBuilder; xref: number } {
  const b = writeObjects(files, o);
  return {
    b,
    xref: b.classicXref([...b.offsets.keys()], "/Root 1 0 R", { free: [0] }),
  };
}

function writeObjStm(files: AttachSpec[], o: PdfOptions): PdfBuilder {
  const b = new PdfBuilder();
  files.forEach((f, i) => b.obj(10 + 2 * i, efStream(f.data, f.encoding)));
  const members = [
    { num: 1, body: catalogOf(files, o) },
    { num: 2, body: PAGES },
    { num: 3, body: PAGE },
    { num: 4, body: treeOf(files) },
    ...files.map((f, i) => ({
      num: 11 + 2 * i,
      body: filespec(f, 10 + 2 * i),
    })),
  ];
  const index = b.objStream(8, members);
  const last = Math.max(9, 9 + 2 * files.length);
  const entries: XrefEntry[] = [];
  for (let n = 0; n <= last; n++) {
    const inStream = index.get(n);
    if (inStream !== undefined) entries.push({ type: 2, f2: 8, f3: inStream });
    else if (b.offsets.has(n)) entries.push({ type: 1, f2: b.offsets.get(n)!, f3: 0 });
    else entries.push(n === 9 ? { type: 1, f2: b.position, f3: 0 } : FREE);
  }
  b.xrefStream(9, entries, "/Root 1 0 R", { predictor: true });
  return b;
}

export function pdfWithAttachments(files: AttachSpec[], o: PdfOptions = {}): Uint8Array {
  return (o.layout === "objstm" ? writeObjStm(files, o) : writeClassic(files, o).b).toBytes();
}

/** A base file with one attachment and an incremental update that replaces its stream. */
export function pdfWithUpdate(first: AttachSpec, replacement: Uint8Array): Uint8Array {
  const { b, xref } = writeClassic([first]);
  b.obj(10, efStream(replacement, first.encoding));
  b.classicXref([10], "/Root 1 0 R", { prev: xref, size: 12 });
  return b.toBytes();
}

/**
 * Adds streams whose byte ranges overlap, for the tests that every byte given to the inflater is charged.
 * The shared bytes are blanks, so no test that uses it is slow. `dict` gets the offsets of all streams.
 */
export function addOverlappingStreams(
  b: PdfBuilder,
  streams: Array<{ num: number; dict: (offsets: string[]) => string; data: Uint8Array }>,
  shared: number,
): void {
  const pad = (n: number) => String(n).padStart(8, "0");
  const blank = streams.map(() => pad(0));
  const open = (s: (typeof streams)[number], offsets: string[], length: number) =>
    concat(latin1(`${s.num} 0 obj\n<< ${s.dict(offsets)} /Length ${pad(length)} >>\nstream\n`), s.data);
  const sizes = streams.map((s) => open(s, blank, 0).length);
  const end = b.position + sizes.reduce((sum, n) => sum + n, 0) + shared;
  let at = b.position;
  const starts = sizes.map((size) => (at += size) - size);
  streams.forEach((s, k) => {
    b.offsets.set(s.num, starts[k]);
    b.raw(open(s, starts.map(pad), end - starts[k] - sizes[k] + s.data.length));
  });
  b.raw(new Uint8Array(shared).fill(0x20)).raw("\nendstream\nendobj\n");
}

const readFixture = (name: string): Uint8Array => new Uint8Array(readFileSync(join(FIXTURE_DIR, name)));
export const xmlFixture = readFixture;
export const PNG_BYTES = Uint8Array.of(
  0x89,
  0x50,
  0x4e,
  0x47,
  0x0d,
  0x0a,
  0x1a,
  0x0a,
  0,
  0,
  0,
  0x0d,
  0x49,
  0x48,
  0x44,
  0x52,
  1,
  2,
  3,
  4,
);

export const XML_ATTACK_FILES = [
  "attribute-flood.xml",
  "billion-laughs.xml",
  "deep.xml",
  "doctype.xml",
  "external-entity-file.xml",
  "external-entity-url.xml",
] as const;

const hex = (bytes: Uint8Array): Uint8Array =>
  latin1(`${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}>`);

/** Every committed fixture: path under __fixtures__/pdf and the function that builds it. */
export const PDF_FIXTURES: Record<string, () => Uint8Array> = {
  "cii-classic.pdf": () => pdfWithAttachments([{ name: "factur-x.xml", data: xmlFixture("cii-invoice.xml") }]),
  "cii-xref-stream.pdf": () =>
    pdfWithAttachments([{ name: "factur-x.xml", data: xmlFixture("cii-invoice.xml") }], { layout: "objstm" }),
  "cii-incremental.pdf": () =>
    pdfWithUpdate({ name: "factur-x.xml", data: xmlFixture("cii-invoice.xml") }, xmlFixture("cii-credit-note.xml")),
  "name-xrechnung.pdf": () => pdfWithAttachments([{ name: "xrechnung.xml", data: xmlFixture("cii-invoice.xml") }]),
  "name-zugferd.pdf": () => pdfWithAttachments([{ name: "zugferd-invoice.xml", data: xmlFixture("cii-invoice.xml") }]),
  "with-png.pdf": () =>
    pdfWithAttachments([
      { name: "logo.png", data: PNG_BYTES, encoding: "none" },
      { name: "factur-x.xml", data: xmlFixture("cii-invoice.xml") },
    ]),
  ...Object.fromEntries(
    XML_ATTACK_FILES.map((file) => [
      `attacks/xml-${file.replace(/\.xml$/, "")}.pdf`,
      () => pdfWithAttachments([{ name: "factur-x.xml", data: xmlFixture(`attacks/${file}`) }]),
    ]),
  ),
  "attacks/inflate-bomb.pdf": () =>
    pdfWithAttachments([
      {
        name: "factur-x.xml",
        data: new Uint8Array(0),
        encoding: { filter: "/FlateDecode", bytes: zlibZeros(25_000_000) },
      },
    ]),
  "attacks/prev-loop.pdf": () => {
    const { b } = writeClassic([{ name: "factur-x.xml", data: xmlFixture("cii-invoice.xml") }]);
    b.classicXref([10], "/Root 1 0 R", { prev: "self", size: 12 });
    return b.toBytes();
  },
  "attacks/name-tree-self.pdf": () => {
    const b = new PdfBuilder();
    const file: AttachSpec = {
      name: "factur-x.xml",
      data: xmlFixture("cii-invoice.xml"),
    };
    b.obj(1, catalogOf([file], { af: false }))
      .obj(2, PAGES)
      .obj(3, PAGE)
      .obj(4, "<< /Kids [4 0 R] >>");
    b.classicXref([1, 2, 3, 4], "/Root 1 0 R", { free: [0] });
    return b.toBytes();
  },
  "attacks/stream-length-beyond.pdf": () => {
    const b = new PdfBuilder();
    const file: AttachSpec = {
      name: "factur-x.xml",
      data: xmlFixture("cii-invoice.xml"),
    };
    b.obj(1, catalogOf([file], {}))
      .obj(2, PAGES)
      .obj(3, PAGE)
      .obj(4, treeOf([file]));
    b.obj(10, stream("/Type /EmbeddedFile", file.data, 99_999_999)).obj(11, filespec(file, 10));
    b.classicXref([1, 2, 3, 4, 10, 11], "/Root 1 0 R", { free: [0] });
    return b.toBytes();
  },
  "attacks/objects-60000.pdf": () => {
    const b = new PdfBuilder();
    const file: AttachSpec = {
      name: "factur-x.xml",
      data: xmlFixture("cii-invoice.xml"),
    };
    b.obj(1, catalogOf([file], {}))
      .obj(2, PAGES)
      .obj(3, PAGE)
      .obj(4, treeOf([file]));
    b.obj(10, efStream(file.data)).obj(11, filespec(file, 10));
    const total = 60_001;
    b.xrefStream(12, new Array<XrefEntry>(total).fill(FREE), "/Root 1 0 R", {
      size: total,
      encode: (d) => zlibZeros(d.length),
    });
    return b.toBytes();
  },
  "attacks/nested-40.pdf": () =>
    pdfWithAttachments([{ name: "factur-x.xml", data: xmlFixture("cii-invoice.xml") }], {
      catalogExtra: `/Deep ${"<< /D ".repeat(40)}null${" >>".repeat(40)}`,
    }),
  "attacks/two-known-names.pdf": () =>
    pdfWithAttachments([
      { name: "factur-x.xml", data: xmlFixture("cii-invoice.xml") },
      { name: "xrechnung.xml", data: xmlFixture("cii-credit-note.xml") },
    ]),
  "attacks/unknown-name.pdf": () => pdfWithAttachments([{ name: "invoice.xml", data: xmlFixture("cii-invoice.xml") }]),
  "attacks/encrypt.pdf": () => {
    const { b, xref } = writeClassic([{ name: "factur-x.xml", data: xmlFixture("cii-invoice.xml") }]);
    b.obj(20, "<< /Filter /Standard /V 1 /R 2 /O (0) /U (0) /P -4 >>");
    b.classicXref([20], "/Root 1 0 R /Encrypt 20 0 R", {
      prev: xref,
      size: 21,
    });
    return b.toBytes();
  },
  "attacks/filter-chain.pdf": () =>
    pdfWithAttachments([
      {
        name: "factur-x.xml",
        data: new Uint8Array(0),
        encoding: {
          filter: "[/ASCIIHexDecode /FlateDecode]",
          bytes: hex(zlibStored(xmlFixture("cii-invoice.xml"))),
        },
      },
    ]),
  "attacks/no-attachment.pdf": () => pdfWithAttachments([]),
  // 64 object streams whose headers each declare and hold 50,000 pairs; a tree of 64 kids loads every one
  "attacks/object-stream-pairs.pdf": () => {
    const b = new PdfBuilder();
    b.obj(1, catalogOf([{ name: "factur-x.xml", data: new Uint8Array(0) }], { af: false }))
      .obj(2, PAGES)
      .obj(3, PAGE)
      .obj(4, `<< /Kids [${Array.from({ length: 64 }, (_, k) => `${100 + k} 0 R`).join(" ")}] >>`);
    const entries = new Array<XrefEntry>(601).fill(FREE);
    for (let k = 0; k < 64; k++) {
      const head = `${100 + k} 0 0 0 `;
      const header = head + "0 0 ".repeat(49_998);
      // a fixed Huffman block: the head as literals, then copies from 4 bytes back, so no zlib version changes a byte
      const w = new BitWriter();
      const literals = (text: string) => latin1(text).forEach((c) => w.code(0x30 + c, 8));
      w.bits(1, 1);
      w.bits(1, 2);
      literals(head);
      for (let left = header.length - head.length; left > 0; ) {
        const len = left >= 261 || left <= 258 ? Math.min(258, left) : left - 3;
        let i = LENGTH_BASE.length - 1;
        while (LENGTH_BASE[i] > len) i--;
        if (i < 23) w.code(i + 1, 7);
        else w.code(0xc0 + i - 23, 8);
        w.bits(len - LENGTH_BASE[i], LENGTH_EXTRA[i]);
        w.code(3, 5);
        left -= len;
      }
      literals("<< >>");
      w.code(0, 7);
      const data = concat(Uint8Array.of(0x78, 0x01), w.finish(), be(adler32(latin1(`${header}<< >>`)), 4));
      b.obj(500 + k, stream(`/Type /ObjStm /N 50000 /First ${header.length} /Filter /FlateDecode`, data));
      entries[500 + k] = { type: 1, f2: b.offsets.get(500 + k)!, f3: 0 };
      entries[100 + k] = { type: 2, f2: 500 + k, f3: 0 };
    }
    for (const n of [1, 2, 3, 4]) entries[n] = { type: 1, f2: b.offsets.get(n)!, f3: 0 };
    entries[600] = { type: 1, f2: b.position, f3: 0 };
    b.xrefStream(600, entries, "/Root 1 0 R");
    return b.toBytes();
  },
  "attacks/truncated.pdf": () => {
    const whole = pdfWithAttachments([{ name: "factur-x.xml", data: xmlFixture("cii-invoice.xml") }]);
    return whole.subarray(0, Math.floor(whole.length * 0.7));
  },
};

/** Writes every committed fixture into the folder; used by the script run named at the top of this file. */
export function writePdfFixtures(dir: string = PDF_FIXTURE_DIR): void {
  for (const [path, build] of Object.entries(PDF_FIXTURES)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), build());
  }
}
