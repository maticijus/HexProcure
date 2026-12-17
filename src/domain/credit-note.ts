import type { MatchException, PoLineKind } from "./matching";

export interface CreditLine {
  poLineId: string | null;
  costCenterId: string | null;
  quantity: number;
  unitPriceMinor: number;
  netMinor: number;
}

export interface CreditNoteContext {
  /** Net of the credited invoice. */
  invoiceNetMinor: number;
  hasOrder: boolean;
  /** What the credited invoice billed per purchase order line. */
  billedByPoLine: Record<
    string,
    { kind: PoLineKind; quantity: number; netMinor: number; quantityByPrice: Record<number, number> }
  >;
  /** Without an order: the budget the credited invoice consumed per cost center. */
  consumedByCostCenter: Record<string, number>;
  /** Lines of the other committed credit notes of the same invoice. */
  creditedBefore: CreditLine[];
}

/** What the credited invoice billed per order line, and per unit price within it. */
export function billedPerPoLine(lines: (CreditLine & { poKind: PoLineKind | null })[]): CreditNoteContext["billedByPoLine"] {
  const billed: CreditNoteContext["billedByPoLine"] = {};
  for (const line of lines) {
    if (!line.poLineId || !line.poKind) continue;
    const sum = billed[line.poLineId] ?? { kind: line.poKind, quantity: 0, netMinor: 0, quantityByPrice: {} };
    const atPrice = sum.quantityByPrice[line.unitPriceMinor] ?? 0;
    billed[line.poLineId] = {
      ...sum,
      quantity: sum.quantity + line.quantity,
      netMinor: sum.netMinor + line.netMinor,
      quantityByPrice: { ...sum.quantityByPrice, [line.unitPriceMinor]: atPrice + line.quantity },
    };
  }
  return billed;
}

export type CreditException = MatchException & { basis: "quantity" | "amount" };

type Totals = Map<string, { quantity: number; netMinor: number }>;

function add(totals: Totals, key: string, line: CreditLine) {
  const before = totals.get(key) ?? { quantity: 0, netMinor: 0 };
  const after = { quantity: before.quantity + line.quantity, netMinor: before.netMinor + line.netMinor };
  totals.set(key, after);
  return after;
}

function over(index: number, basis: CreditException["basis"], actual: number, expected: number, poLineId?: string): CreditException {
  return {
    type: "OVER_CREDITED",
    invoiceLineIndex: index,
    ...(poLineId ? { poLineId } : {}),
    detail: `Cumulative credited ${actual} exceeds billed ${expected}`,
    figures: { actual, expected },
    basis,
  };
}

const isGoods = (ctx: CreditNoteContext, line: CreditLine) =>
  ctx.hasOrder && ctx.billedByPoLine[line.poLineId ?? ""]?.kind !== "SERVICE";

/** What one cap adds up: a cost center, a service order line, or a goods order line at one unit price. */
function keyOf(ctx: CreditNoteContext, line: CreditLine) {
  if (!ctx.hasOrder) return line.costCenterId ?? "";
  return isGoods(ctx, line) ? `${line.poLineId}@${line.unitPriceMinor}` : (line.poLineId ?? "");
}

/** Goods are capped by the quantity billed at that price, so no price frees more than it billed. */
function checkCap(ctx: CreditNoteContext, line: CreditLine, total: { quantity: number; netMinor: number }, index: number) {
  if (!ctx.hasOrder) {
    const consumed = ctx.consumedByCostCenter[line.costCenterId ?? ""] ?? 0;
    return total.netMinor > consumed ? [over(index, "amount", total.netMinor, consumed)] : [];
  }
  const poLineId = line.poLineId ?? "";
  const billed = ctx.billedByPoLine[poLineId];
  const goods = isGoods(ctx, line);
  const actual = goods ? total.quantity : total.netMinor;
  const expected = goods ? (billed?.quantityByPrice[line.unitPriceMinor] ?? 0) : billed.netMinor;
  return actual > expected ? [over(index, goods ? "quantity" : "amount", actual, expected, poLineId)] : [];
}

/** Net basis. Every cap counts this credit note together with the other committed ones. */
export function checkCreditNote(ctx: CreditNoteContext, lines: CreditLine[]): CreditException[] {
  const totals: Totals = new Map();
  for (const line of ctx.creditedBefore) add(totals, keyOf(ctx, line), line);
  let net = ctx.creditedBefore.reduce((sum, l) => sum + l.netMinor, 0);
  return lines.flatMap((line, i) => {
    net += line.netMinor;
    const overNet = net > ctx.invoiceNetMinor ? [over(i, "amount", net, ctx.invoiceNetMinor)] : [];
    return [...overNet, ...checkCap(ctx, line, add(totals, keyOf(ctx, line), line), i)];
  });
}
