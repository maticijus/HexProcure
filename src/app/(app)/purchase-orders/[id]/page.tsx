import Link from "next/link";
import { notFound } from "next/navigation";
import { sql } from "drizzle-orm";
import { Card, Fact, StatusPill, TABLE_HEAD, PageHeader } from "@/components/ui";
import { PoDetailActions, type GoodsLine, type ServiceLine } from "@/components/PoDetailActions";
import { PoRowActions } from "@/components/PoRowActions";
import { db } from "@/lib/db";
import { formatMoney } from "@/lib/format";
import { isUuid } from "@/lib/ids";
import { getCurrentUser } from "@/lib/session";
import { sumLinesMinor } from "@/lib/ui-text";
import { enumLabel, t } from "@/lib/i18n";

export const dynamic = "force-dynamic";

interface Header { status: string; currency: string; supplier: string; cost_center: string; requisition_id: string | null }
interface Line {
  id: string; description: string; kind: "GOODS" | "SERVICE"; quantity_ordered: number; unit_price_minor: number;
  category: string | null; received: string; accepted_count: string; invoiced_qty: string; invoiced_amount: string;
}

async function load(id: string) {
  const [header] = (await db.execute(sql`
    SELECT po.status, po.currency, po.requisition_id, s.name AS supplier, c.name AS cost_center
    FROM purchase_orders po
    JOIN suppliers s ON s.id = po.supplier_id
    JOIN cost_centers c ON c.id = po.cost_center_id
    WHERE po.id = ${id}`)).rows as unknown as Header[];
  if (!header) return null;
  const lines = (await db.execute(sql`
    SELECT pl.id, pl.description, pl.kind, pl.quantity_ordered, pl.unit_price_minor, CASE WHEN cp.name IS NULL THEN c.name ELSE cp.name || ' / ' || c.name END AS category,
      COALESCE((SELECT SUM(rl.quantity_received) FROM receipt_lines rl WHERE rl.po_line_id = pl.id), 0) AS received,
      (SELECT COUNT(*) FROM receipt_lines rl WHERE rl.po_line_id = pl.id) AS accepted_count,
      COALESCE((SELECT SUM(il.quantity) FROM invoice_lines il WHERE il.po_line_id = pl.id), 0) AS invoiced_qty,
      COALESCE((SELECT SUM(il.amount_minor) FROM invoice_lines il WHERE il.po_line_id = pl.id), 0) AS invoiced_amount
    FROM po_lines pl LEFT JOIN categories c ON c.id = pl.category_id
      LEFT JOIN categories cp ON cp.id = c.parent_id WHERE pl.purchase_order_id = ${id} ORDER BY pl.description`)).rows as unknown as Line[];
  return { header, lines };
}

export default async function PurchaseOrderDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await getCurrentUser();
  if (!user || !isUuid(id)) notFound();
  const data = await load(id);
  if (!data) notFound();
  const { header, lines } = data;
  const open = header.status === "OPEN";
  const total = sumLinesMinor(lines.map((l) => ({ quantity: l.quantity_ordered, unitPriceMinor: l.unit_price_minor })));
  const goods: GoodsLine[] = lines
    .filter((l) => l.kind === "GOODS")
    .map((l) => ({ id: l.id, description: l.description, remaining: l.quantity_ordered - Number(l.received) }));
  const services: ServiceLine[] = lines
    .filter((l) => l.kind === "SERVICE")
    .map((l) => ({ id: l.id, description: l.description, accepted: Number(l.accepted_count) > 0 }));
  const canManage = ["MANAGER", "FINANCE", "ADMIN"].includes(user.role);
  const money = (n: number) => formatMoney(n, header.currency);

  return (
    <div>
      <PageHeader title={t("purchaseOrders.po_n", { id: id.slice(0, 8) })}>
        <span data-testid="status"><StatusPill status={header.status} /></span>
      </PageHeader>
      <Link href="/purchase-orders" className="mb-4 block w-fit text-[13px] text-gray-500 hover:underline">{t("purchaseOrders.purchase_orders")}</Link>
      <Card>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 p-5">
          <Fact label={t("common.supplier")}>{header.supplier}</Fact>
          <Fact label={t("common.cost_center")}>{header.cost_center}</Fact>
          <Fact label={t("common.total")}>{money(total)}</Fact>
          <Fact label={t("common.requisition")}>
            {header.requisition_id
              ? <Link href={`/requisitions/${header.requisition_id}`} className="text-[var(--brand)] hover:underline">{t("purchaseOrders.view")}</Link>
              : t("purchaseOrders.none")}
          </Fact>
        </div>
        <div className="px-5 pb-5">
          <PoRowActions poId={id} status={header.status} hasServices={false} canSend={user.role === "FINANCE" || user.role === "ADMIN"} />
        </div>
      </Card>
      <Card title={t("common.lines")}>
        <table className="w-full text-[13px]">
          <thead><tr className={TABLE_HEAD}>
            <th className="px-5 py-3">{t("common.description")}</th><th className="px-5 py-3">{t("categories.category")}</th><th className="px-5 py-3">{t("common.kind")}</th>
            <th className="px-5 py-3">{t("purchaseOrders.ordered")}</th><th className="px-5 py-3">{t("purchaseOrders.received")}</th>
            <th className="px-5 py-3">{t("purchaseOrders.accepted")}</th><th className="px-5 py-3">{t("purchaseOrders.invoiced")}</th>
          </tr></thead>
          <tbody>
            {lines.map((l) => {
              const service = l.kind === "SERVICE";
              return (
                <tr key={l.id} className="border-t border-gray-100">
                  <td className="px-5 py-3">{l.description}</td>
                  <td className="px-5 py-3">{l.category ?? t("categories.uncategorised")}</td>
                  <td className="px-5 py-3">{enumLabel("kind", l.kind)}</td>
                  <td className="px-5 py-3">{service ? money(l.quantity_ordered * l.unit_price_minor) : l.quantity_ordered}</td>
                  <td className="px-5 py-3">{service ? "n/a" : Number(l.received)}</td>
                  <td className="px-5 py-3">{service ? (Number(l.accepted_count) > 0 ? t("common.yes") : t("common.no")) : Number(l.received)}</td>
                  <td className="px-5 py-3">{service ? money(Number(l.invoiced_amount)) : Number(l.invoiced_qty)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Card>
      <PoDetailActions poId={id} open={open} canCancel={open && canManage} goods={goods} services={services} />
    </div>
  );
}
