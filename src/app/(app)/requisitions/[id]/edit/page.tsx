import { notFound, redirect } from "next/navigation";
import { sql } from "drizzle-orm";
import { RequisitionForm } from "@/components/RequisitionForm";
import { db } from "@/lib/db";
import { mayEdit, type LifecycleStatus } from "@/domain/requisition-lifecycle";
import { toMajorUnitsInput } from "@/lib/format";
import { isUuid } from "@/lib/ids";
import { getCurrentUser } from "@/lib/session";
import { resolveLocale } from "@/lib/i18n/request";

export const dynamic = "force-dynamic";

interface Header { status: LifecycleStatus; currency: string; supplier_id: string; cost_center_id: string; requester_id: string; client_reference: string | null }
interface Line { description: string; kind: "GOODS" | "SERVICE"; quantity: number; unit_price_minor: number; category_id: string | null }

export default async function EditRequisitionPage({ params }: { params: Promise<{ id: string }> }) {
  await resolveLocale();
  const { id } = await params;
  const user = await getCurrentUser();
  if (!user || !isUuid(id)) notFound();
  const [header] = (await db.execute(sql`
    SELECT status, currency, supplier_id, cost_center_id, requester_id, client_reference
    FROM requisitions WHERE id = ${id}`)).rows as unknown as Header[];
  if (!header) notFound();
  if (!mayEdit(header.status, { role: user.role, isRequester: user.id === header.requester_id })) redirect(`/requisitions/${id}`);
  const lines = (await db.execute(sql`
    SELECT description, kind, quantity, unit_price_minor, category_id
    FROM requisition_lines WHERE requisition_id = ${id} ORDER BY description, id`)).rows as unknown as Line[];
  return (
    <RequisitionForm
      initial={{
        id,
        supplierId: header.supplier_id,
        costCenterId: header.cost_center_id,
        currency: header.currency,
        clientReference: header.client_reference,
        lines: lines.map((l) => ({
          kind: l.kind,
          description: l.description,
          quantity: Number(l.quantity),
          unitPrice: toMajorUnitsInput(Number(l.unit_price_minor), header.currency),
          categoryId: l.category_id ?? "",
        })),
      }}
    />
  );
}
