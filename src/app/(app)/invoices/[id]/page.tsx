import Link from "next/link";
import { notFound } from "next/navigation";
import { sql } from "drizzle-orm";
import { Card, Fact, StatusPill, TABLE_HEAD, PageHeader } from "@/components/ui";
import type { MatchException } from "@/domain/matching";
import { formatBps, invoiceTaxSummary } from "@/domain/invoice-tax";
import { InvoiceActions } from "@/components/InvoiceActions";
import { db } from "@/lib/db";
import { formatDateValue, formatMoney } from "@/lib/format";
import { exceptionSentence } from "@/lib/exception-text";
import { isUuid } from "@/lib/ids";
import { getCurrentUser } from "@/lib/session";
import { sumLinesMinor } from "@/lib/ui-text";
import { enumLabel, t } from "@/lib/i18n";

export const dynamic = "force-dynamic";

interface Header {
  number: string; status: string; exceptions: MatchException[]; currency: string;
  supplier: string; supplier_id: string; purchase_order_id: string; po_created_at: string;
  stated_tax_minor: number | null;
}
interface Line {
  description: string | null; kind: string | null; quantity: number; unit_price_minor: number; amount_minor: number | null; tax_rate_bps: number | null;
}

async function load(id: string) {
  const [header] = (await db.execute(sql`
    SELECT i.number, i.status, i.exceptions, i.purchase_order_id, i.supplier_id, i.stated_tax_minor, po.currency, po.created_at AS po_created_at, s.name AS supplier
    FROM invoices i
    JOIN purchase_orders po ON po.id = i.purchase_order_id
    JOIN suppliers s ON s.id = i.supplier_id
    WHERE i.id = ${id}`)).rows as unknown as Header[];
  if (!header) return null;
  const lines = (await db.execute(sql`
    SELECT pl.description, pl.kind, il.quantity, il.unit_price_minor, il.amount_minor, il.tax_rate_bps
    FROM invoice_lines il LEFT JOIN po_lines pl ON pl.id = il.po_line_id
    WHERE il.invoice_id = ${id} ORDER BY pl.description`)).rows as unknown as Line[];
  const poLineIds = header.exceptions.flatMap((x) => (x.poLineId ? [x.poLineId] : []));
  const described = poLineIds.length
    ? ((await db.execute(sql`SELECT id, description FROM po_lines WHERE id IN (${sql.join(poLineIds.map((i) => sql`${i}::uuid`), sql`, `)})`)).rows as unknown as { id: string; description: string }[])
    : [];
  return { header, lines, poLineNames: new Map(described.map((r) => [r.id, r.description])) };
}

const lineTotal = (l: Line) => l.amount_minor ?? l.quantity * l.unit_price_minor;

export default async function InvoiceDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await getCurrentUser();
  if (!user || !isUuid(id)) notFound();
  const data = await load(id);
  if (!data) notFound();
  const { header, lines, poLineNames } = data;
  const money = (n: number) => formatMoney(n, header.currency);
  const finance = user.role === "FINANCE" || user.role === "ADMIN";
  const total = sumLinesMinor(lines.map((l) => ({ quantity: 1, unitPriceMinor: lineTotal(l) })));
  const tax = invoiceTaxSummary(
    lines.map((l) => ({ quantity: l.quantity, unitPriceMinor: l.unit_price_minor, amountMinor: l.amount_minor, taxRateBps: l.tax_rate_bps })),
    header.currency,
    header.stated_tax_minor,
  );
  const orNotGiven = (n: number | null) => (n === null ? t("invoices.tax_not_given") : money(n));

  return (
    <div>
      <PageHeader title={t("invoices.invoice_n", { number: header.number })}>
        <span data-testid="status"><StatusPill status={header.status} /></span>
      </PageHeader>
      <Link href="/invoices" className="mb-4 block w-fit text-[13px] text-gray-500 hover:underline">{t("common.invoices")}</Link>
      <Card>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 p-5">
          <Fact label={t("common.supplier")}><Link href={`/suppliers/${header.supplier_id}`} className="text-[var(--brand)] hover:underline">{header.supplier}</Link></Fact>
          <Fact label={t("invoices.purchase_order")}><Link href={`/purchase-orders/${header.purchase_order_id}`} className="text-[var(--brand)] hover:underline">{t("invoices.po_for_supplier", { supplier: header.supplier, date: formatDateValue(header.po_created_at) })}</Link>
            <div className="font-mono text-xs text-gray-400">{header.purchase_order_id.slice(0, 8)}</div></Fact>
          <Fact label={t("invoices.net_total")}><span data-testid="net-total">{money(total)}</span></Fact>
          <Fact label={t("invoices.tax_total")}><span data-testid="tax-total">{orNotGiven(tax.taxMinor)}</span></Fact>
          <Fact label={t("invoices.gross_total")}><span data-testid="gross-total">{orNotGiven(tax.grossMinor)}</span></Fact>
          <Fact label={t("invoices.stated_tax_total")}><span data-testid="stated-tax">{orNotGiven(header.stated_tax_minor)}</span></Fact>
          <Fact label={t("invoices.tax_difference")}><span data-testid="tax-difference">{orNotGiven(tax.differenceMinor)}</span></Fact>
        </div>
      </Card>
      <Card title={t("common.lines")}>
        <table className="w-full text-[13px]">
          <thead><tr className={TABLE_HEAD}>
            <th className="px-5 py-3">{t("common.description")}</th><th className="px-5 py-3">{t("common.qty")}</th>
            <th className="px-5 py-3">{t("common.unit_price")}</th><th className="px-5 py-3">{t("common.line_total")}</th>
            <th className="px-5 py-3">{t("invoices.tax_rate")}</th><th className="px-5 py-3">{t("invoices.tax")}</th>
          </tr></thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={i} className="border-t border-gray-100">
                <td className="px-5 py-3">{l.description ?? t("invoices.unmatched_line")}</td>
                <td className="px-5 py-3">{l.quantity}</td>
                <td className="px-5 py-3">{money(l.unit_price_minor)}</td>
                <td className="px-5 py-3">{money(lineTotal(l))}</td>
                <td className="px-5 py-3">{l.tax_rate_bps === null ? t("invoices.tax_not_given") : formatBps(l.tax_rate_bps)}</td>
                <td className="px-5 py-3">{orNotGiven(tax.lineTaxMinor[i])}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      {header.exceptions.length > 0 && (
        <Card title={t("invoices.match_exceptions")}>
          <table className="w-full text-[13px]">
            <thead><tr className={TABLE_HEAD}>
              <th className="px-5 py-3">{t("invoices.type")}</th><th className="px-5 py-3">{t("invoices.invoice_line")}</th>
              <th className="px-5 py-3">{t("invoices.po_line")}</th><th className="px-5 py-3">{t("invoices.expected_vs_actual")}</th>
            </tr></thead>
            <tbody>
              {header.exceptions.map((x, i) => (
                <tr key={i} className="border-t border-gray-100">
                  <td className="px-5 py-3 font-medium">{enumLabel("matchException", x.type)}</td>
                  <td className="px-5 py-3">{x.invoiceLineIndex + 1}</td>
                  <td className="px-5 py-3">{(x.poLineId && poLineNames.get(x.poLineId)) || t("invoices.po_line_none")}</td>
                  <td className="px-5 py-3">{exceptionSentence(x, money)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      <InvoiceActions
        invoiceId={id}
        canMatch={header.status === "PENDING" || header.status === "EXCEPTION"}
        canApprove={header.status === "MATCHED" && finance}
      />
    </div>
  );
}
