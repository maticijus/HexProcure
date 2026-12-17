import type { MatchException, PoLineKind } from "./matching";

export interface CreditLine {
  poLineId: string | null;
  costCenterId: string | null;
  quantity: number;
  netMinor: number;
}

export interface CreditNoteContext {
  /** Net of the credited invoice. */
  invoiceNetMinor: number;
  hasOrder: boolean;
  /** What the credited invoice billed per purchase order line. */
  billedByPoLine: Record<string, { kind: PoLineKind; quantity: number; netMinor: number }>;
  /** Without an order: the budget the credited invoice consumed per cost center. */
  consumedByCostCenter: Record<string, number>;
  /** Lines of the other committed credit notes of the same invoice. */
  creditedBefore: CreditLine[];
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

const keyOf = (ctx: CreditNoteContext, line: CreditLine) => (ctx.hasOrder ? line.poLineId : line.costCenterId) ?? "";

/** The cap of one order line (goods by quantity, services by amount) or of one cost center. */
function checkKey(ctx: CreditNoteContext, key: string, total: { quantity: number; netMinor: number }, index: number) {
  if (!ctx.hasOrder) {
    const consumed = ctx.consumedByCostCenter[key] ?? 0;
    return total.netMinor > consumed ? [over(index, "amount", total.netMinor, consumed)] : [];
  }
  const billed = ctx.billedByPoLine[key] ?? { kind: "GOODS", quantity: 0, netMinor: 0 };
  const basis = billed.kind === "SERVICE" ? "amount" : "quantity";
  const [actual, expected] =
    basis === "amount" ? [total.netMinor, billed.netMinor] : [total.quantity, billed.quantity];
  return actual > expected ? [over(index, basis, actual, expected, key)] : [];
}

/** Net basis. Every cap counts this credit note together with the other committed ones. */
export function checkCreditNote(ctx: CreditNoteContext, lines: CreditLine[]): CreditException[] {
  const totals: Totals = new Map();
  for (const line of ctx.creditedBefore) add(totals, keyOf(ctx, line), line);
  let net = ctx.creditedBefore.reduce((sum, l) => sum + l.netMinor, 0);
  return lines.flatMap((line, i) => {
    net += line.netMinor;
    const key = keyOf(ctx, line);
    const overNet = net > ctx.invoiceNetMinor ? [over(i, "amount", net, ctx.invoiceNetMinor)] : [];
    return [...overNet, ...checkKey(ctx, key, add(totals, key, line), i)];
  });
}
