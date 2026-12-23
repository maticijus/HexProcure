// Takes the XML invoice out of a PDF that carries it as an attached file.
// Works on bytes. Reads the trailer and cross-reference chain, then only the objects it needs:
// catalog, Names, EmbeddedFiles tree, AF, file specifications and their streams. It repairs nothing,
// decrypts nothing and never reads page content, metadata, fonts, forms or scripts. It does not parse the XML.
import { inflateSync } from "node:zlib";
import {
  EInvoicePdfRefusal,
  KNOWN_EINVOICE_NAMES,
  MAX_PDF_BYTES,
  MAX_PDF_EMBEDDED_FILES,
  MAX_PDF_INFLATE_RATIO,
  MAX_PDF_INFLATED_TOTAL_BYTES,
  MAX_PDF_NAME_TREE_DEPTH,
  MAX_PDF_NAME_TREE_NODES,
  MAX_PDF_NESTING,
  MAX_PDF_OBJECT_STREAMS,
  MAX_PDF_OBJECTS,
  MAX_PDF_REF_CHAIN,
  MAX_PDF_SCAN_BYTES,
  MAX_PDF_SECTIONS,
  MAX_PDF_SUBSECTIONS,
  MAX_PDF_TOKEN_BYTES,
  MAX_PDF_VALUES,
  MAX_PDF_XML_BYTES,
  type EInvoicePdfRule,
} from "@/domain/einvoice-pdf";

const fail = (rule: EInvoicePdfRule): never => {
  throw new EInvoicePdfRefusal(rule);
};

type Ref = { t: "ref"; num: number };
type Name = { t: "name"; v: string };
type Str = { t: "str"; v: Uint8Array };
type Dict = Map<string, Value>;
type Value = null | boolean | number | Ref | Name | Str | Value[] | Dict;
type Entry = { t: "free" } | { t: "off"; offset: number } | { t: "cmp"; stm: number };
interface Loaded {
  value: Value;
  data?: Uint8Array;
}

const isRef = (v: Value): v is Ref => typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Map) && v.t === "ref";
const isName = (v: Value): v is Name => typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Map) && v.t === "name";
const isStr = (v: Value): v is Str => typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Map) && v.t === "str";
const isDict = (v: Value): v is Dict => v instanceof Map;
const isInt = (v: Value): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set([0x28, 0x29, 0x3c, 0x3e, 0x5b, 0x5d, 0x7b, 0x7d, 0x2f, 0x25]);
const isRegular = (c: number) => !WS.has(c) && !DELIM.has(c);
const isDigit = (c: number) => c >= 0x30 && c <= 0x39;
const hexDigit = (c: number): number =>
  c >= 0x30 && c <= 0x39 ? c - 0x30 : c >= 0x41 && c <= 0x46 ? c - 0x37 : c >= 0x61 && c <= 0x66 ? c - 0x57 : -1;
/** A flat Latin-1 string of bytes. Appending one character at a time would build a rope of about 29 heap bytes per byte. */
const latin1 = (b: Uint8Array, start: number, end: number): string =>
  Buffer.from(b.buffer, b.byteOffset + start, end - start).toString("latin1");
const startsWith = (b: Uint8Array, at: number, word: string): boolean => {
  if (at < 0 || at + word.length > b.length) return false;
  for (let i = 0; i < word.length; i++) if (b[at + i] !== word.charCodeAt(i)) return false;
  return true;
};

/** What one read has spent against the caps. A caller can pass its own to see it. */
export interface PdfWork {
  /** Bytes the reader goes over: tokens and blanks, the input of every inflate, the entries of a name array per visit. */
  scanned: number;
  values: number;
  subsections: number;
  /** Every byte a stream decodes to, unfiltered streams and predictor output included. */
  decoded: number;
  /** Object streams opened, counted before they are loaded. */
  objectStreams: number;
  /** Bytes made into flat strings, for the tests: a name built in another way does not count here. */
  text: number;
}
const scan = (work: PdfWork, n: number): void => {
  work.scanned += n;
  if (work.scanned > MAX_PDF_SCAN_BYTES) fail("PDF_LIMIT");
};

class Scanner {
  pos: number;
  constructor(
    readonly b: Uint8Array,
    pos: number,
    private readonly work: PdfWork,
  ) {
    this.pos = pos;
  }
  private tick(n = 1): void {
    scan(this.work, n);
  }
  private text(b: Uint8Array, start: number, end: number): string {
    this.work.text += end - start;
    return latin1(b, start, end);
  }
  skipWs(): void {
    while (this.pos < this.b.length) {
      const c = this.b[this.pos];
      if (WS.has(c)) {
        this.pos++;
        this.tick();
      } else if (c === 0x25) {
        while (this.pos < this.b.length && this.b[this.pos] !== 10 && this.b[this.pos] !== 13) {
          this.pos++;
          this.tick();
        }
      } else break;
    }
  }
  atEnd(): boolean {
    return this.pos >= this.b.length;
  }
  peekWord(word: string): boolean {
    this.skipWs();
    return startsWith(this.b, this.pos, word);
  }
  /** A run of regular characters, at most MAX_PDF_TOKEN_BYTES long. */
  token(): string {
    this.skipWs();
    const start = this.pos;
    while (this.pos < this.b.length && isRegular(this.b[this.pos])) {
      this.pos++;
      if (this.pos - start > MAX_PDF_TOKEN_BYTES) fail("PDF_LIMIT");
    }
    this.tick(this.pos - start);
    if (this.pos === start) fail("PDF_DAMAGED");
    return this.text(this.b, start, this.pos);
  }
  expect(word: string): void {
    if (this.token() !== word) fail("PDF_DAMAGED");
  }
  int(): number {
    const t = this.token();
    if (t.length > 15 || !/^[0-9]+$/.test(t)) return fail("PDF_DAMAGED");
    return Number(t);
  }
  value(depth: number): Value {
    if (++this.work.values > MAX_PDF_VALUES) fail("PDF_LIMIT");
    this.skipWs();
    if (this.atEnd()) return fail("PDF_DAMAGED");
    const c = this.b[this.pos];
    if (c === 0x2f) return this.name();
    if (c === 0x28) return this.literal();
    if (c === 0x3c) {
      if (this.b[this.pos + 1] === 0x3c) return this.dict(depth + 1);
      return this.hex();
    }
    if (c === 0x5b) return this.array(depth + 1);
    if (!isRegular(c)) return fail("PDF_DAMAGED");
    return this.bare();
  }
  private bare(): Value {
    const t = this.token();
    if (t === "true") return true;
    if (t === "false") return false;
    if (t === "null") return null;
    if (t.length <= 20 && /^[+-]?[0-9]*\.?[0-9]*$/.test(t) && /[0-9]/.test(t)) {
      const n = Number(t);
      if (/^[0-9]+$/.test(t) && Number.isSafeInteger(n)) {
        const back = this.pos;
        this.skipWs();
        if (this.pos < this.b.length && isDigit(this.b[this.pos])) {
          const g = this.token();
          if (/^[0-9]+$/.test(g) && g.length <= 5) {
            this.skipWs();
            const after = this.b[this.pos + 1];
            if (this.b[this.pos] === 0x52 && (after === undefined || !isRegular(after))) {
              this.pos++;
              return { t: "ref", num: n };
            }
          }
        }
        this.pos = back;
      }
      return n;
    }
    return fail("PDF_DAMAGED");
  }
  private name(): Name {
    this.pos++;
    const start = this.pos;
    while (this.pos < this.b.length && isRegular(this.b[this.pos])) {
      this.pos++;
      if (this.pos - start > MAX_PDF_TOKEN_BYTES) fail("PDF_LIMIT");
    }
    this.tick(this.pos - start);
    const out = new Uint8Array(this.pos - start);
    let n = 0;
    for (let i = start; i < this.pos; i++) {
      const c = this.b[i];
      const hi = c === 0x23 && i + 2 < this.pos ? hexDigit(this.b[i + 1]) : -1;
      const lo = hi < 0 ? -1 : hexDigit(this.b[i + 2]);
      if (lo < 0) out[n++] = c;
      else {
        out[n++] = hi * 16 + lo;
        i += 2;
      }
    }
    return { t: "name", v: this.text(out, 0, n) };
  }
  private literal(): Str {
    this.pos++;
    const out: number[] = [];
    let level = 1;
    while (true) {
      if (this.pos >= this.b.length) return fail("PDF_DAMAGED");
      if (out.length > MAX_PDF_TOKEN_BYTES) fail("PDF_LIMIT");
      this.tick();
      const c = this.b[this.pos++];
      if (c === 0x28) {
        level++;
        out.push(c);
      } else if (c === 0x29) {
        if (--level === 0) break;
        out.push(c);
      } else if (c === 0x5c) {
        const e = this.b[this.pos++];
        if (e === undefined) return fail("PDF_DAMAGED");
        const simple: Record<number, number> = { 0x6e: 10, 0x72: 13, 0x74: 9, 0x62: 8, 0x66: 12 };
        if (e in simple) out.push(simple[e]);
        else if (e >= 0x30 && e <= 0x37) {
          let v = e - 0x30;
          for (let k = 0; k < 2 && this.pos < this.b.length && this.b[this.pos] >= 0x30 && this.b[this.pos] <= 0x37; k++) {
            v = v * 8 + (this.b[this.pos++] - 0x30);
          }
          out.push(v & 255);
        } else if (e === 13) {
          if (this.b[this.pos] === 10) this.pos++;
        } else if (e !== 10) out.push(e);
      } else out.push(c);
    }
    return { t: "str", v: Uint8Array.from(out) };
  }
  private hex(): Str {
    this.pos++;
    const digits: number[] = [];
    while (true) {
      if (this.pos >= this.b.length) return fail("PDF_DAMAGED");
      if (digits.length > 2 * MAX_PDF_TOKEN_BYTES) fail("PDF_LIMIT");
      this.tick();
      const c = this.b[this.pos++];
      if (c === 0x3e) break;
      if (WS.has(c)) continue;
      const v = parseInt(String.fromCharCode(c), 16);
      if (Number.isNaN(v)) return fail("PDF_DAMAGED");
      digits.push(v);
    }
    if (digits.length % 2) digits.push(0);
    const out = new Uint8Array(digits.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = digits[2 * i] * 16 + digits[2 * i + 1];
    return { t: "str", v: out };
  }
  private array(depth: number): Value[] {
    if (depth > MAX_PDF_NESTING) fail("PDF_LIMIT");
    this.pos++;
    const out: Value[] = [];
    while (true) {
      this.skipWs();
      if (this.atEnd()) return fail("PDF_DAMAGED");
      if (this.b[this.pos] === 0x5d) {
        this.pos++;
        return out;
      }
      out.push(this.value(depth));
    }
  }
  private dict(depth: number): Dict {
    if (depth > MAX_PDF_NESTING) fail("PDF_LIMIT");
    this.pos += 2;
    const out: Dict = new Map();
    while (true) {
      this.skipWs();
      if (this.atEnd()) return fail("PDF_DAMAGED");
      if (this.b[this.pos] === 0x3e) {
        if (this.b[this.pos + 1] !== 0x3e) return fail("PDF_DAMAGED");
        this.pos += 2;
        return out;
      }
      if (this.b[this.pos] !== 0x2f) return fail("PDF_DAMAGED");
      const key = this.name().v;
      out.set(key, this.value(depth));
    }
  }
}

const asciiLower = (s: string): string => s.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));

function decodeText(bytes: Uint8Array): string {
  let out = "";
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    for (let i = 2; i + 1 < bytes.length; i += 2) out += String.fromCharCode(bytes[i] * 256 + bytes[i + 1]);
  } else if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    for (let i = 2; i + 1 < bytes.length; i += 2) out += String.fromCharCode(bytes[i + 1] * 256 + bytes[i]);
  } else if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    out = new TextDecoder().decode(bytes.subarray(3));
  } else for (const c of bytes) out += String.fromCharCode(c);
  return out;
}

/** The known name of an attachment, or null. The first-version spelling is not a known name. */
export function knownNameOf(name: string): (typeof KNOWN_EINVOICE_NAMES)[number] | null {
  if (name === "ZUGFeRD-invoice.xml") return null;
  const lower = asciiLower(name);
  return KNOWN_EINVOICE_NAMES.find((n) => n === lower) ?? null;
}

/** Undoes a PNG predictor. `spend` is charged with the output size before the output is allocated. */
function unpredict(data: Uint8Array, parms: Dict | null, spend: (bytes: number) => void): Uint8Array {
  const predictor = parms?.get("Predictor");
  if (predictor === undefined || predictor === null || predictor === 1) return data;
  if (typeof predictor !== "number" || predictor < 10 || predictor > 15) return fail("PDF_UNSUPPORTED");
  const int = (key: string, fallback: number): number => {
    const v = parms?.get(key);
    return v === undefined ? fallback : isInt(v) && v >= 1 ? v : fail("PDF_DAMAGED");
  };
  const colors = int("Colors", 1);
  const bpc = int("BitsPerComponent", 8);
  const columns = int("Columns", 1);
  if (colors > 32 || bpc > 16 || columns > 1 << 20) return fail("PDF_LIMIT");
  const rowBytes = Math.ceil((colors * bpc * columns) / 8);
  const bpp = Math.max(1, Math.ceil((colors * bpc) / 8));
  if (data.length % (rowBytes + 1) !== 0) return fail("PDF_DAMAGED");
  const rows = data.length / (rowBytes + 1);
  spend(rows * rowBytes);
  const out = new Uint8Array(rows * rowBytes);
  for (let r = 0; r < rows; r++) {
    const type = data[r * (rowBytes + 1)];
    const src = r * (rowBytes + 1) + 1;
    const dst = r * rowBytes;
    for (let i = 0; i < rowBytes; i++) {
      const left = i >= bpp ? out[dst + i - bpp] : 0;
      const up = r > 0 ? out[dst - rowBytes + i] : 0;
      const upLeft = r > 0 && i >= bpp ? out[dst - rowBytes + i - bpp] : 0;
      let add: number;
      if (type === 0) add = 0;
      else if (type === 1) add = left;
      else if (type === 2) add = up;
      else if (type === 3) add = (left + up) >> 1;
      else if (type === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        add = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      } else return fail("PDF_DAMAGED");
      out[dst + i] = (data[src + i] + add) & 255;
    }
  }
  return out;
}

class PdfReader {
  private readonly entries = new Map<number, Entry>();
  private entryTotal = 0;
  private root: Value = null;
  private readonly cache = new Map<number, Loaded>();
  private loads = 0;
  /** Objects being loaded right now: a reference back into one of them is a cycle. */
  private readonly loading = new Set<number>();
  /** False while the cross-reference sections are read: values there must be direct. */
  private ready = false;
  private readonly objStreams = new Map<number, { data: Uint8Array; first: number; at: Map<number, number> }>();

  constructor(
    private readonly b: Uint8Array,
    private readonly work: PdfWork,
  ) {}

  extract(): { name: string; xml: Uint8Array } {
    this.readSections();
    this.ready = true;
    return this.findInvoice();
  }

  // ---- cross-reference chain ----

  private readSections(): void {
    const tail = Math.max(0, this.b.length - 2048);
    let at = -1;
    for (let i = this.b.length - 9; i >= tail; i--) {
      if (startsWith(this.b, i, "startxref")) {
        at = i;
        break;
      }
    }
    if (at < 0) fail("PDF_DAMAGED");
    const sc = new Scanner(this.b, at + 9, this.work);
    let next: number | null = sc.int();
    const visited = new Set<number>();
    let sections = 0;
    while (next !== null) {
      if (next >= this.b.length || visited.has(next)) fail("PDF_DAMAGED");
      visited.add(next);
      if (++sections > MAX_PDF_SECTIONS) fail("PDF_LIMIT");
      next = this.readSection(next, visited, () => {
        if (++sections > MAX_PDF_SECTIONS) fail("PDF_LIMIT");
      });
    }
    if (this.root === null) fail("PDF_DAMAGED");
  }

  private readSection(offset: number, visited: Set<number>, countSection: () => void): number | null {
    const sc = new Scanner(this.b, offset, this.work);
    sc.skipWs();
    const local = new Map<number, Entry>();
    let trailer: Dict;
    if (startsWith(this.b, sc.pos, "xref")) {
      sc.pos += 4;
      while (!sc.peekWord("trailer")) {
        if (++this.work.subsections > MAX_PDF_SUBSECTIONS) fail("PDF_LIMIT");
        const first = sc.int();
        const count = sc.int();
        this.entryTotal += count;
        if (this.entryTotal > MAX_PDF_OBJECTS) fail("PDF_LIMIT");
        for (let i = 0; i < count; i++) {
          const off = sc.int();
          sc.int();
          const kind = sc.token();
          if (kind !== "n" && kind !== "f") fail("PDF_DAMAGED");
          if (!local.has(first + i)) local.set(first + i, kind === "f" ? { t: "free" } : { t: "off", offset: off });
        }
      }
      sc.expect("trailer");
      const dict = sc.value(0);
      if (!isDict(dict)) return fail("PDF_DAMAGED");
      trailer = dict;
      this.checkTrailer(trailer);
      const hybrid = trailer.get("XRefStm");
      if (hybrid !== undefined) {
        if (!isInt(hybrid) || hybrid >= this.b.length || visited.has(hybrid)) return fail("PDF_DAMAGED");
        visited.add(hybrid);
        countSection();
        const extra = this.readXrefStream(hybrid);
        for (const [num, entry] of extra.entries) {
          const have = local.get(num);
          if (have === undefined || have.t === "free") local.set(num, entry);
        }
      }
    } else {
      const section = this.readXrefStream(offset);
      trailer = section.dict;
      for (const [num, entry] of section.entries) local.set(num, entry);
    }
    for (const [num, entry] of local) if (!this.entries.has(num)) this.entries.set(num, entry);
    if (this.root === null && trailer.has("Root")) this.root = trailer.get("Root") ?? null;
    const prev = trailer.get("Prev");
    if (prev === undefined) return null;
    return isInt(prev) ? prev : fail("PDF_DAMAGED");
  }

  private checkTrailer(dict: Dict): void {
    if (dict.has("Encrypt")) fail("PDF_ENCRYPTED");
  }

  private readXrefStream(offset: number): { dict: Dict; entries: Map<number, Entry> } {
    const obj = this.parseIndirect(offset, undefined);
    if (!isDict(obj.value) || obj.data === undefined) return fail("PDF_DAMAGED");
    const dict = obj.value;
    this.checkTrailer(dict);
    const w = dict.get("W");
    if (!Array.isArray(w) || w.length !== 3 || !w.every((x) => isInt(x) && x <= 8)) return fail("PDF_DAMAGED");
    const widths = w as number[];
    const rowBytes = widths[0] + widths[1] + widths[2];
    if (rowBytes === 0) return fail("PDF_DAMAGED");
    const size = dict.get("Size");
    let index = dict.get("Index");
    if (index === undefined) index = isInt(size ?? null) ? [0, size as number] : fail("PDF_DAMAGED");
    if (!Array.isArray(index) || index.length % 2 !== 0 || !index.every(isInt)) return fail("PDF_DAMAGED");
    let total = 0;
    for (let i = 1; i < index.length; i += 2) total += index[i] as number;
    this.entryTotal += total;
    if (this.entryTotal > MAX_PDF_OBJECTS) fail("PDF_LIMIT");
    const data = this.decode(dict, obj.data, { maxOut: total * (rowBytes + 1) + 1, ratio: false });
    if (data.length < total * rowBytes) fail("PDF_DAMAGED");
    const entries = new Map<number, Entry>();
    let at = 0;
    const field = (width: number, fallback: number): number => {
      if (width === 0) return fallback;
      let v = 0;
      for (let k = 0; k < width; k++) v = v * 256 + data[at++];
      return v;
    };
    for (let i = 0; i < index.length; i += 2) {
      for (let k = 0; k < (index[i + 1] as number); k++) {
        const type = field(widths[0], 1);
        const f2 = field(widths[1], 0);
        field(widths[2], 0);
        const num = (index[i] as number) + k;
        if (entries.has(num)) continue;
        if (type === 0) entries.set(num, { t: "free" });
        else if (type === 1) entries.set(num, { t: "off", offset: f2 });
        else if (type === 2) entries.set(num, { t: "cmp", stm: f2 });
        else return fail("PDF_DAMAGED");
      }
    }
    return { dict, entries };
  }

  // ---- objects ----

  private parseIndirect(offset: number, expect: number | undefined, plain = false): Loaded {
    if (offset < 0 || offset >= this.b.length) fail("PDF_DAMAGED");
    const sc = new Scanner(this.b, offset, this.work);
    const num = sc.int();
    sc.int();
    sc.expect("obj");
    if (expect !== undefined && num !== expect) fail("PDF_DAMAGED");
    const value = sc.value(0);
    let data: Uint8Array | undefined;
    if (sc.peekWord("stream")) {
      if (plain || !isDict(value)) return fail("PDF_DAMAGED");
      sc.pos += 6;
      if (this.b[sc.pos] === 13 && this.b[sc.pos + 1] === 10) sc.pos += 2;
      else if (this.b[sc.pos] === 10) sc.pos += 1;
      else return fail("PDF_DAMAGED");
      const declared = value.get("Length");
      const length = isRef(declared ?? null) ? this.plainInt(declared as Ref) : declared;
      if (!isInt(length ?? null)) return fail("PDF_DAMAGED");
      const start = sc.pos;
      const end = start + (length as number);
      if (end > this.b.length) fail("PDF_DAMAGED");
      data = this.b.subarray(start, end);
      sc.pos = end;
      let slack = 0;
      while (slack < 4 && (this.b[sc.pos] === 10 || this.b[sc.pos] === 13 || this.b[sc.pos] === 32)) {
        sc.pos++;
        slack++;
      }
      if (!startsWith(this.b, sc.pos, "endstream")) fail("PDF_DAMAGED");
      sc.pos += 9;
    }
    sc.expect("endobj");
    return { value, data };
  }

  private plainInt(ref: Ref): number {
    if (!this.ready) fail("PDF_DAMAGED");
    const entry = this.entries.get(ref.num);
    if (entry?.t === "off") {
      const v = this.parseIndirect(entry.offset, ref.num, true).value;
      return isInt(v) ? v : fail("PDF_DAMAGED");
    }
    const v = this.load(ref.num).value;
    return isInt(v) ? v : fail("PDF_DAMAGED");
  }

  private load(num: number): Loaded {
    const cached = this.cache.get(num);
    if (cached) return cached;
    if (!this.ready || this.loading.has(num)) fail("PDF_DAMAGED");
    if (++this.loads > MAX_PDF_OBJECTS) fail("PDF_LIMIT");
    const entry = this.entries.get(num);
    let out: Loaded;
    this.loading.add(num);
    try {
      if (entry === undefined || entry.t === "free") out = { value: null };
      else if (entry.t === "off") out = this.parseIndirect(entry.offset, num);
      else out = { value: this.fromObjStream(entry.stm, num) };
    } finally {
      this.loading.delete(num);
    }
    this.cache.set(num, out);
    return out;
  }

  private fromObjStream(stm: number, num: number): Value {
    let holder = this.objStreams.get(stm);
    if (!holder) {
      if (this.entries.get(stm)?.t !== "off") return fail("PDF_DAMAGED");
      // counted when it is opened: opening one can need another, for its /Length or its /Filter
      if (++this.work.objectStreams > MAX_PDF_OBJECT_STREAMS) fail("PDF_LIMIT");
      const obj = this.load(stm);
      if (!isDict(obj.value) || obj.data === undefined) return fail("PDF_DAMAGED");
      const n = obj.value.get("N");
      const first = obj.value.get("First");
      if (!isInt(n ?? null) || !isInt(first ?? null)) return fail("PDF_DAMAGED");
      if ((n as number) > MAX_PDF_OBJECTS) fail("PDF_LIMIT");
      // the header holds two integers per member: charged before they are read, not after
      this.work.values += 2 * (n as number);
      if (this.work.values > MAX_PDF_VALUES) fail("PDF_LIMIT");
      const data = this.decode(obj.value, obj.data, { maxOut: MAX_PDF_INFLATED_TOTAL_BYTES, ratio: false });
      if ((first as number) > data.length) fail("PDF_DAMAGED");
      const head = new Scanner(data.subarray(0, first as number), 0, this.work);
      const at = new Map<number, number>();
      for (let i = 0; i < (n as number); i++) {
        const member = head.int();
        const off = head.int();
        if (!at.has(member)) at.set(member, off);
      }
      holder = { data, first: first as number, at };
      this.objStreams.set(stm, holder);
    }
    const off = holder.at.get(num);
    if (off === undefined) return null;
    if (holder.first + off >= holder.data.length) fail("PDF_DAMAGED");
    return new Scanner(holder.data, holder.first + off, this.work).value(0);
  }

  /** Follows references to a value. Streams count as their dictionary through `loaded`. */
  private resolved(v: Value | undefined): Loaded {
    let current: Value = v ?? null;
    let out: Loaded = { value: current };
    const seen = new Set<number>();
    let hops = 0;
    while (isRef(current)) {
      if (seen.has(current.num)) fail("PDF_DAMAGED");
      seen.add(current.num);
      out = this.load(current.num);
      current = out.value;
      if (isRef(current) && ++hops > MAX_PDF_REF_CHAIN) fail("PDF_LIMIT");
    }
    return out;
  }
  private resolve(v: Value | undefined): Value {
    return this.resolved(v).value;
  }

  // ---- streams ----

  private decode(dict: Dict, raw: Uint8Array, opts: { maxOut: number; ratio: boolean }): Uint8Array {
    let filter = this.resolve(dict.get("Filter"));
    let parms = this.resolve(dict.get("DecodeParms"));
    if (Array.isArray(filter)) {
      if (filter.length > 1) return fail("PDF_UNSUPPORTED");
      filter = filter.length === 1 ? this.resolve(filter[0]) : null;
      if (Array.isArray(parms)) parms = parms.length === 1 ? this.resolve(parms[0]) : null;
    }
    const parmsDict = isDict(parms) ? parms : null;
    const spend = (bytes: number): void => {
      this.work.decoded += bytes;
      if (this.work.decoded > MAX_PDF_INFLATED_TOTAL_BYTES) fail("PDF_LIMIT");
    };
    if (filter === null) {
      if (raw.length > opts.maxOut) fail("PDF_LIMIT");
      spend(raw.length);
      return unpredict(raw, parmsDict, spend);
    }
    if (!isName(filter) || filter.v !== "FlateDecode") return fail("PDF_UNSUPPORTED");
    if (raw.length === 0) fail("PDF_DAMAGED");
    const cap = Math.min(
      opts.maxOut,
      MAX_PDF_INFLATED_TOTAL_BYTES - this.work.decoded,
      opts.ratio ? raw.length * MAX_PDF_INFLATE_RATIO : Infinity,
    );
    if (cap < 1) fail("PDF_LIMIT");
    // the input costs time even when nothing comes out, and streams may overlap in the file: charged before the inflate
    scan(this.work, raw.length);
    let out: Uint8Array;
    try {
      out = inflateSync(raw, { maxOutputLength: cap });
    } catch (error) {
      return fail((error as { code?: string }).code === "ERR_BUFFER_TOO_LARGE" ? "PDF_LIMIT" : "PDF_DAMAGED");
    }
    spend(out.length);
    return unpredict(out, parmsDict, spend);
  }

  // ---- the invoice ----

  private findInvoice(): { name: string; xml: Uint8Array } {
    const catalog = this.resolve(this.root);
    if (!isDict(catalog)) return fail("PDF_DAMAGED");
    const specs: Value[] = [];
    const seen = new Set<number>();
    const add = (v: Value | undefined): void => {
      if (v === undefined || v === null) return;
      if (isRef(v)) {
        if (seen.has(v.num)) return;
        seen.add(v.num);
      }
      if (specs.length >= MAX_PDF_EMBEDDED_FILES) fail("PDF_LIMIT");
      specs.push(v);
    };
    const names = this.resolve(catalog.get("Names"));
    if (isDict(names) && names.has("EmbeddedFiles")) this.walkTree(names.get("EmbeddedFiles") ?? null, 1, new Set(), { n: 0 }, add);
    const af = this.resolve(catalog.get("AF"));
    if (Array.isArray(af)) for (const item of af) add(item);

    const found = new Map<number, { name: (typeof KNOWN_EINVOICE_NAMES)[number]; stream: Ref }>();
    for (const spec of specs) {
      const dict = this.resolve(spec);
      if (!isDict(dict)) continue;
      const uf = this.resolve(dict.get("UF"));
      const f = this.resolve(dict.get("F"));
      const label = isStr(uf) ? uf : isStr(f) ? f : null;
      const name = label && label.v.length <= 1024 ? knownNameOf(decodeText(label.v)) : null;
      if (name === null) continue;
      const ef = this.resolve(dict.get("EF"));
      if (!isDict(ef)) continue;
      const stream = ef.get("F") ?? ef.get("UF");
      if (stream === undefined || !isRef(stream)) continue;
      // two known names on one stream: the earlier name of KNOWN_EINVOICE_NAMES wins, not the order in the file
      const prior = found.get(stream.num);
      if (!prior || KNOWN_EINVOICE_NAMES.indexOf(name) < KNOWN_EINVOICE_NAMES.indexOf(prior.name)) found.set(stream.num, { name, stream });
    }
    if (found.size === 0) fail("PDF_NO_EINVOICE");
    if (found.size > 1) fail("PDF_SEVERAL_EINVOICES");
    const [{ name, stream }] = [...found.values()];
    const obj = this.resolved(stream);
    if (!isDict(obj.value) || obj.data === undefined) return fail("PDF_DAMAGED");
    const xml = this.decode(obj.value, obj.data, { maxOut: MAX_PDF_XML_BYTES, ratio: true });
    return { name, xml: Uint8Array.prototype.slice.call(xml) as Uint8Array };
  }

  private walkTree(
    node: Value,
    depth: number,
    visited: Set<number>,
    count: { n: number },
    add: (v: Value | undefined) => void,
  ): void {
    if (depth > MAX_PDF_NAME_TREE_DEPTH) fail("PDF_LIMIT");
    if (isRef(node)) {
      if (visited.has(node.num)) fail("PDF_DAMAGED");
      visited.add(node.num);
    }
    if (++count.n > MAX_PDF_NAME_TREE_NODES) fail("PDF_LIMIT");
    const dict = this.resolve(node);
    if (!isDict(dict)) return fail("PDF_DAMAGED");
    const leaves = this.resolve(dict.get("Names"));
    if (Array.isArray(leaves)) {
      // parsed once, but walked again for every node that shares it
      scan(this.work, leaves.length);
      for (let i = 1; i < leaves.length; i += 2) add(leaves[i]);
    }
    const kids = this.resolve(dict.get("Kids"));
    if (Array.isArray(kids)) {
      if (kids.length > MAX_PDF_NAME_TREE_NODES) fail("PDF_LIMIT");
      for (const kid of kids) this.walkTree(kid, depth + 1, visited, count, add);
    }
  }
}

/** Returns the XML bytes of the attached invoice and the known file name that matched. Never parses the XML. */
export function extractEInvoiceXml(
  bytes: Uint8Array,
  work: PdfWork = { scanned: 0, values: 0, subsections: 0, decoded: 0, objectStreams: 0, text: 0 },
): { name: string; xml: Uint8Array } {
  if (bytes.length > MAX_PDF_BYTES) throw new EInvoicePdfRefusal("PDF_TOO_LARGE");
  if (!startsWith(bytes, 0, "%PDF-")) throw new EInvoicePdfRefusal("PDF_NOT_A_PDF");
  try {
    return new PdfReader(bytes, work).extract();
  } catch (error) {
    if (error instanceof EInvoicePdfRefusal) throw error;
    // not raised on purpose (a bug or an engine limit): the user gets PDF_DAMAGED, the caller and the tests get the cause
    throw new EInvoicePdfRefusal("PDF_DAMAGED", { cause: error });
  }
}
