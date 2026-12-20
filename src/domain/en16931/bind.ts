import { CII_TABLE } from "./binding-cii";
import { UBL_CREDIT_NOTE_TABLE, UBL_TABLE } from "./binding-ubl";
import type { BindingRow, EInvoiceDocument, Group, Val, XmlNode } from "./model";

const MAX_SAMPLES = 10;
const SAFE_SEGMENT = /^[A-Za-z][A-Za-z0-9:._-]{0,80}$/;
const STEP = /^([a-z]+:[A-Za-z]+|\.)(?:\[([^\]=!~]+)(!?)(~?)=([^\]]+)\])?$/;

interface Predicate {
  /** Child names to walk from the candidate; empty means the candidate itself. */
  path: string[];
  attr?: string;
  negate: boolean;
  /** Compare after upper-casing the value, as the Schematron does for the VAT scheme id. */
  fold: boolean;
  literals: string[];
  /** The id of a root field whose text the value is compared with (`$BT-5`). */
  ref?: string;
}
interface Step {
  /** A canonical name, or "." for the element the walk stands on. */
  name: string;
  predicate?: Predicate;
}
interface Compiled {
  row: BindingRow;
  steps: Step[];
}
interface Table {
  byGroup: Map<string, Compiled[]>;
  /** Ids that other rows name as their group: such a row makes groups, every other row makes fields. */
  groups: Set<string>;
  refs: Map<string, Compiled[]>;
}

/** Splits a path at the slashes that are not inside a predicate. */
export function splitPath(path: string): string[] {
  return path.match(/(?:[^/[]|\[[^\]]*\])+/g) ?? [];
}

function compileStep(text: string): Step {
  const match = STEP.exec(text);
  if (!match) throw new Error(`bad binding step: ${text}`);
  const [, name, left, bang, tilde, value] = match;
  if (left === undefined) return { name };
  const parts = left.split("/");
  const last = parts[parts.length - 1];
  const attr = last.startsWith("@") ? last.slice(1) : undefined;
  const path = attr === undefined ? parts : parts.slice(0, -1);
  const ref = value.startsWith("$") ? value.slice(1) : undefined;
  return {
    name,
    predicate: {
      path,
      attr,
      negate: bang === "!",
      fold: tilde === "~",
      literals: ref ? [] : value.split("|"),
      ref,
    },
  };
}

const tables = new WeakMap<BindingRow[], Table>();

function compile(rows: BindingRow[]): Table {
  const cached = tables.get(rows);
  if (cached) return cached;
  const byGroup = new Map<string, Compiled[]>();
  for (const row of rows) {
    const list = byGroup.get(row.group) ?? [];
    list.push({ row, steps: splitPath(row.path).map(compileStep) });
    byGroup.set(row.group, list);
  }
  const refs = new Map<string, Compiled[]>();
  for (const compiled of byGroup.get("ROOT") ?? []) {
    refs.set(compiled.row.id, [...(refs.get(compiled.row.id) ?? []), compiled]);
  }
  const table = { byGroup, refs, groups: new Set(byGroup.keys()) };
  tables.set(rows, table);
  return table;
}

class Binding {
  readonly visited = new Set<XmlNode>();
  private readonly refText = new Map<string, string | undefined>();

  constructor(
    readonly root: XmlNode,
    private readonly table: Table,
  ) {
    this.visited.add(root);
  }

  private reference(id: string): string | undefined {
    if (!this.refText.has(id)) {
      const first = (this.table.refs.get(id) ?? []).flatMap((c) => this.resolve(this.root, c.steps))[0];
      this.refText.set(id, first?.text);
    }
    return this.refText.get(id);
  }

  /** Whether the predicate holds for a candidate, with the elements it looked at on the way. */
  private holds(element: XmlNode, predicate: Predicate): { ok: boolean; seen: XmlNode[] } {
    let targets = [element];
    const seen: XmlNode[] = [];
    for (const name of predicate.path) {
      targets = targets.flatMap((t) => t.children.filter((c) => c.name === name));
      for (const target of targets) seen.push(target);
    }
    const wanted = predicate.ref === undefined ? undefined : this.reference(predicate.ref);
    const equal = targets.some((t) => {
      const value = predicate.attr === undefined ? t.text : t.attrs[predicate.attr];
      if (value === undefined) return false;
      if (predicate.ref !== undefined) return value === wanted;
      return predicate.literals.includes(predicate.fold ? value.toUpperCase() : value);
    });
    return { ok: equal !== predicate.negate, seen };
  }

  /** The elements a path reaches from `from`. The elements on the way count as read only for a path that gets to its end.
   *  Each candidate and the elements its predicate looked at are marked once, when a path below it got to its end, so
   *  the cost is linear in the elements walked. */
  resolve(from: XmlNode, steps: Step[]): XmlNode[] {
    const found: XmlNode[] = [];
    const walk = (at: XmlNode, index: number): boolean => {
      if (index === steps.length) {
        found.push(at);
        return true;
      }
      const step = steps[index];
      const candidates = step.name === "." ? [at] : at.children;
      let reached = false;
      for (const child of candidates) {
        if (step.name !== "." && child.name !== step.name) continue;
        const verdict = step.predicate ? this.holds(child, step.predicate) : undefined;
        if (verdict && !verdict.ok) continue;
        if (!walk(child, index + 1)) continue;
        reached = true;
        this.visited.add(child);
        for (const node of verdict?.seen ?? []) this.visited.add(node);
      }
      return reached;
    };
    walk(from, 0);
    return found;
  }

  fill(element: XmlNode, groupId: string, line?: number): Group {
    const group: Group = { bt: {}, bg: {} };
    if (line !== undefined) group.line = line;
    for (const { row, steps } of this.table.byGroup.get(groupId) ?? []) {
      const matches = this.resolve(element, steps);
      if (!this.table.groups.has(row.id)) {
        const values: Val[] = [];
        for (const match of matches) {
          if (row.attr === undefined) values.push({ text: match.text, attrs: { ...match.attrs } });
          else if (match.attrs[row.attr] !== undefined) values.push({ text: match.attrs[row.attr], attrs: {} });
        }
        if (values.length > 0) group.bt[row.id] = [...(group.bt[row.id] ?? []), ...values];
      } else if (matches.length > 0) {
        const children = matches.map((match, index) => this.fill(match, row.id, row.id === "BG-25" ? index + 1 : line));
        group.bg[row.id] = [...(group.bg[row.id] ?? []), ...children];
      }
    }
    return group;
  }
}

function sample(path: string[]): string {
  return path.every((segment) => SAFE_SEGMENT.test(segment)) ? path.join("/") : "?";
}

/** The topmost elements nobody read, in document order, each with its path. */
function unreadElements(root: XmlNode, visited: Set<XmlNode>, sampleLimit: number): { count: number; samples: string[] } {
  let count = 0;
  const samples: string[] = [];
  const walk = (parent: XmlNode, path: string[]) => {
    for (const child of parent.children) {
      const at = [...path, child.name];
      if (visited.has(child)) {
        walk(child, at);
      } else {
        count++;
        const text = sample(at);
        if (samples.length < sampleLimit && (text === "?" || !samples.includes(text))) samples.push(text);
      }
    }
  };
  walk(root, [root.name]);
  return { count, samples };
}

export function bindTable(
  root: XmlNode,
  rows: BindingRow[],
  sampleLimit = MAX_SAMPLES,
): { doc: Group; unread: { count: number; samples: string[] } } {
  const binding = new Binding(root, compile(rows));
  const doc = binding.fill(root, "ROOT");
  return { doc, unread: unreadElements(root, binding.visited, sampleLimit) };
}

/** Reads the node tree of a document into the groups of the EN 16931 model. Reads nothing as a number. */
export function bindEn16931(
  document: EInvoiceDocument,
  sampleLimit = MAX_SAMPLES,
): { doc: Group; unread: { count: number; samples: string[] } } {
  const table = document.format === "CII" ? CII_TABLE : document.root === "CreditNote" ? UBL_CREDIT_NOTE_TABLE : UBL_TABLE;
  return bindTable(document.node, table, sampleLimit);
}
