import Link from "next/link";
import { notFound } from "next/navigation";
import { sql } from "drizzle-orm";
import { BTN_SECONDARY, Card, Fact, StatusPill, TABLE_HEAD, PageHeader } from "@/components/ui";
import type { MatchException } from "@/domain/matching";
import { formatBps } from "@/domain/invoice-tax";
import { invoiceActions, type InvoiceStatusValue } from "@/domain/invoice-approval";
import { mayResubmit } from "@/domain/invoice-resubmit";
import { InvoiceActions } from "@/components/InvoiceActions";
import { InvoiceRuleCheck } from "@/components/InvoiceRuleCheck";
import { CreditNoteVoid } from "@/components/CreditNoteVoid";
import { InvoicePayment } from "./InvoicePayment";
import { db } from "@/lib/db";
import { formatDate, formatDateValue, formatMoney } from "@/lib/format";
import { exceptionSentence } from "@/lib/exception-text";
import { isUuid } from "@/lib/ids";
import { getCurrentUser } from "@/lib/session";
import { getInvoice } from "@/lib/services/reads";
import { ruleFieldsByKey } from "@/lib/services/einvoice-check-read";
import { DomainError } from "@/lib/services/p2p";
import { todayIso } from "@/lib/timezone";
import { currentLocaleName, enumLabel, t } from "@/lib/i18n";
import { resolveLocale } from "@/lib/i18n/request";

export const dynamic = "force-dynamic";

async function load(id: string) {
  const invoice = await getInvoice(id).catch((error) => {
    if (error instanceof DomainError && error.code === "NOT_FOUND") return null;
    throw error;
  });
  if (!invoice) return null;
  const exceptions = invoice.exceptions as MatchException[];
  const [po] = invoice.purchaseOrderId
    ? ((await db.execute(sql`SELECT created_at FROM purchase_orders WHERE id = ${invoice.purchaseOrderId}`)).rows as unknown as { created_at: string }[])
    : [];
  const poLineIds = exceptions.flatMap((x) => (x.poLineId ? [x.poLineId] : []));
  const described = poLineIds.length
    ? ((await db.execute(sql`SELECT id, description FROM po_lines WHERE id IN (${sql.join(poLineIds.map((i) => sql`${i}::uuid`), sql`, `)})`)).rows as unknown as { id: string; description: string }[])
    : [];
  return { invoice, exceptions, poCreatedAt: po?.created_at ?? null, poLineNames: new Map(described.map((r) => [r.id, r.description])) };
}

export default async function InvoiceDetailPage({ params }: { params: Promise<{ id: string }> }) {
  await resolveLocale();
  const { id } = await params;
  const user = await getCurrentUser();
  if (!user || !isUuid(id)) notFound();
  const data = await load(id);
  if (!data) notFound();
  const { invoice, exceptions, poCreatedAt, poLineNames } = data;
  const { lines } = invoice;
  const ruleFields = invoice.ruleCheck ? await ruleFieldsByKey(invoice.ruleCheck.ruleSet.id) : {};
  const money = (n: number) => formatMoney(n, invoice.currency);
  const finance = user.role === "FINANCE" || user.role === "ADMIN";
  const paid = invoice.paymentStatus === "PAID";
  const creditNote = invoice.kind === "CREDIT_NOTE";
  const approved = invoice.status === "APPROVED";
  const day = (iso: string | null) => (iso === null ? t("invoices.not_set") : formatDate(iso));
  const orNotGiven = (n: number | null) => (n === null ? t("invoices.tax_not_given") : money(n));
  const orderId = invoice.purchaseOrderId;
  const closed = invoice.status === "REJECTED" || invoice.status === "VOIDED";
  const actions = invoiceActions(
    {
      kind: invoice.kind as "INVOICE" | "CREDIT_NOTE",
      status: invoice.status as InvoiceStatusValue,
      hasOrder: orderId !== null,
      enteredById: invoice.enteredBy?.id ?? null,
      approvedById: invoice.approvedBy?.id ?? null,
      steps: invoice.approvalSteps.map((s) => ({ role: s.role, decidedById: s.decidedById })),
    },
    { id: user.id, role: user.role },
  );

  return (
    <div>
      <PageHeader title={t(creditNote ? "invoices.credit_note_n" : "invoices.invoice_n", { number: invoice.number })}>
        <span data-testid="status"><StatusPill status={invoice.status} /></span>
        {!creditNote && approved && finance && (
          <Link href={`/invoices/new?creditOf=${id}`} className={BTN_SECONDARY}>{t("invoices.create_credit_note")}</Link>
        )}
      </PageHeader>
      <Link href="/invoices" className="mb-4 block w-fit text-[13px] text-gray-500 hover:underline">{t("common.invoices")}</Link>
      <Card>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 p-5">
          <Fact label={t("common.supplier")}><Link href={`/suppliers/${invoice.supplierId}`} className="text-[var(--brand)] hover:underline">{invoice.supplier}</Link></Fact>
          <Fact label={t("invoices.purchase_order")}>
            {orderId && poCreatedAt ? (
              <>
                <Link href={`/purchase-orders/${orderId}`} className="text-[var(--brand)] hover:underline">{t("invoices.po_for_supplier", { supplier: invoice.supplier, date: formatDateValue(poCreatedAt) })}</Link>
                <div className="font-mono text-xs text-gray-400">{orderId.slice(0, 8)}</div>
              </>
            ) : t("invoices.no_purchase_order")}
          </Fact>
          <Fact label={t("invoices.net_total")}><span data-testid="net-total">{money(invoice.totalMinor)}</span></Fact>
          <Fact label={t("invoices.tax_total")}><span data-testid="tax-total">{orNotGiven(invoice.taxMinor)}</span></Fact>
          <Fact label={t("invoices.gross_total")}><span data-testid="gross-total">{orNotGiven(invoice.grossMinor)}</span></Fact>
          <Fact label={t("invoices.stated_tax_total")}><span data-testid="stated-tax">{orNotGiven(invoice.statedTaxMinor)}</span></Fact>
          <Fact label={t("invoices.tax_difference")}><span data-testid="tax-difference">{orNotGiven(invoice.taxDifferenceMinor)}</span></Fact>
          <Fact label={t("invoices.entered_by")}><span data-testid="entered-by">{invoice.enteredBy?.name ?? "-"}</span></Fact>
          <Fact label={t("invoices.approved_by")}><span data-testid="approved-by">{invoice.approvedBy?.name ?? "-"}</span></Fact>
          {creditNote && (
            <Fact label={t("invoices.credits_invoice")}>
              <Link href={`/invoices/${invoice.creditedInvoiceId}`} className="text-[var(--brand)] hover:underline">{invoice.creditedInvoiceNumber}</Link>
            </Fact>
          )}
          {!creditNote && approved && (
            <>
              <Fact label={t("invoices.credited_amount")}><span data-testid="credited">{money(invoice.creditedMinor ?? 0)}</span></Fact>
              <Fact label={t("invoices.open_amount")}><span data-testid="open-amount">{money(invoice.openMinor ?? 0)}</span></Fact>
              <Fact label={t("invoices.open_amount_gross")}><span data-testid="open-gross">{orNotGiven(invoice.openGrossMinor)}</span></Fact>
            </>
          )}
        </div>
      </Card>
      {closed && invoice.closedAt && (
        <Card title={t("invoices.closed")}>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 p-5">
            <Fact label={t("invoices.closed_on")}>{formatDateValue(invoice.closedAt)}</Fact>
            <Fact label={t("invoices.closed_by")}><span data-testid="closed-by">{invoice.closedBy?.name ?? "-"}</span></Fact>
            <Fact label={t("invoices.close_reason")}><span data-testid="close-reason">{invoice.closeReason}</span></Fact>
          </div>
          {mayResubmit({ kind: invoice.kind as "INVOICE" | "CREDIT_NOTE", status: invoice.status as InvoiceStatusValue, enteredById: invoice.enteredBy?.id ?? null }, { id: user.id, role: user.role }) && (
            <div className="px-5 pb-5">
              <Link data-testid="resubmit-link" href={`/invoices/new?resubmit=${id}`} className={BTN_SECONDARY}>{t("invoices.edit_and_resubmit")}</Link>
            </div>
          )}
        </Card>
      )}
      {invoice.paymentStatus !== null && <Card title={t("invoices.payment")}>
        <div className="grid grid-cols-2 md:grid-cols-5 gap-4 p-5">
          <Fact label={t("invoices.payment_status")}>
            <span data-testid="payment-status"><StatusPill status={invoice.paymentStatus} /></span>
            {invoice.overdue && <span data-testid="overdue" className="ml-2 text-xs text-red-700">{t("invoices.overdue")}</span>}
          </Fact>
          <Fact label={t("invoices.issue_date")}><span data-testid="issue-date">{day(invoice.issueDate)}</span></Fact>
          <Fact label={t("invoices.payment_terms_days")}><span data-testid="terms-days">{invoice.paymentTermsDays ?? t("invoices.not_set")}</span></Fact>
          <Fact label={t("invoices.due_date")}><span data-testid="due-date">{day(invoice.dueDate)}</span></Fact>
          <Fact label={t("invoices.paid_on")}><span data-testid="paid-on">{day(invoice.paidOn)}</span></Fact>
        </div>
        {finance && (
          <InvoicePayment
            key={`${invoice.issueDate}-${invoice.dueDate}-${invoice.paymentTermsDays}-${invoice.paymentStatus}`}
            invoiceId={id}
            approved={invoice.status === "APPROVED"}
            paid={paid}
            issueDate={invoice.issueDate}
            dueDate={invoice.dueDate}
            paymentTermsDays={invoice.paymentTermsDays}
            today={todayIso()}
          />
        )}
      </Card>}
      <Card title={t("common.lines")}>
        <table className="w-full text-[13px]">
          <thead><tr className={TABLE_HEAD}>
            <th className="px-5 py-3">{t("common.description")}</th>
            {!orderId && <th className="px-5 py-3">{t("common.cost_center")}</th>}
            <th className="px-5 py-3">{t("common.qty")}</th>
            <th className="px-5 py-3">{t("common.unit_price")}</th><th className="px-5 py-3">{t("common.line_total")}</th>
            <th className="px-5 py-3">{t("invoices.tax_rate")}</th><th className="px-5 py-3">{t("invoices.tax")}</th>
          </tr></thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={i} className="border-t border-gray-100">
                <td className="px-5 py-3">{l.description ?? t("invoices.unmatched_line")}</td>
                {!orderId && <td className="px-5 py-3">{l.costCenter}</td>}
                <td className="px-5 py-3">{l.quantity}</td>
                <td className="px-5 py-3">{money(l.unitPriceMinor)}</td>
                <td className="px-5 py-3">{money(l.lineTotalMinor)}</td>
                <td className="px-5 py-3">{l.taxRateBps === null ? t("invoices.tax_not_given") : formatBps(l.taxRateBps)}</td>
                <td className="px-5 py-3">{orNotGiven(l.lineTaxMinor)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      {invoice.approvalSteps.length > 0 && (
        <Card title={t("invoices.approval_steps")}>
          <table className="w-full text-[13px]">
            <thead><tr className={TABLE_HEAD}>
              <th className="px-5 py-3">{t("invoices.step")}</th><th className="px-5 py-3">{t("invoices.approver_role")}</th>
              <th className="px-5 py-3">{t("invoices.decided_by")}</th><th className="px-5 py-3">{t("invoices.decided_on")}</th>
            </tr></thead>
            <tbody>
              {invoice.approvalSteps.map((s) => (
                <tr key={s.sequence} className="border-t border-gray-100">
                  <td className="px-5 py-3">{s.sequence + 1}</td>
                  <td className="px-5 py-3">{enumLabel("role", s.role)}</td>
                  <td className="px-5 py-3">{s.decidedBy ?? t("invoices.waiting")}</td>
                  <td className="px-5 py-3">{s.decidedAt ? formatDateValue(s.decidedAt) : "-"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {invoice.einvoiceCheck && currentLocaleName() !== "en" && (
        <p data-testid="rule-texts-english" className="mb-2 text-xs text-gray-500">{t("invoices.rule_texts_english")}</p>
      )}
      <InvoiceRuleCheck ruleCheck={invoice.ruleCheck} einvoiceCheck={invoice.einvoiceCheck} ruleFields={ruleFields} />
      {exceptions.length > 0 && (
        <Card title={t("invoices.match_exceptions")}>
          <table className="w-full text-[13px]">
            <thead><tr className={TABLE_HEAD}>
              <th className="px-5 py-3">{t("invoices.type")}</th><th className="px-5 py-3">{t("invoices.invoice_line")}</th>
              <th className="px-5 py-3">{t("invoices.po_line")}</th><th className="px-5 py-3">{t("invoices.expected_vs_actual")}</th>
            </tr></thead>
            <tbody>
              {exceptions.map((x, i) => (
                <tr key={i} className="border-t border-gray-100">
                  <td className="px-5 py-3 font-medium">{enumLabel("matchException", x.type)}</td>
                  <td className="px-5 py-3">{x.invoiceLineIndex + 1}</td>
                  <td className="px-5 py-3">{(x.poLineId && poLineNames.get(x.poLineId)) || (x.type === "OVER_CREDITED" ? "-" : t("invoices.po_line_none"))}</td>
                  <td className="px-5 py-3">{exceptionSentence(x, money)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      <CreditNoteVoid invoiceId={id} facts={{ kind: invoice.kind as "INVOICE" | "CREDIT_NOTE", status: invoice.status as InvoiceStatusValue, approvedById: invoice.approvedBy?.id ?? null }} viewer={{ id: user.id, role: user.role }} />
      <InvoiceActions invoiceId={id} actions={actions} creditNote={creditNote} />
    </div>
  );
}
