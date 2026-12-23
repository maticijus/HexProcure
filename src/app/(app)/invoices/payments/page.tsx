import { getCurrentUser } from "@/lib/session";
import { PageHeader } from "@/components/ui";
import { addDaysIso } from "@/domain/dates";
import { fileState } from "@/domain/payment-file";
import { listExportableInvoices, listPaymentFileItems, listPaymentFiles } from "@/lib/services/payment-files";
import { todayIso } from "@/lib/timezone";
import { t } from "@/lib/i18n";
import { PaymentExport } from "./PaymentExport";
import { resolveLocale } from "@/lib/i18n/request";

export const dynamic = "force-dynamic";

export default async function PaymentsPage() {
  await resolveLocale();
  const user = await getCurrentUser();
  if (!user || (user.role !== "FINANCE" && user.role !== "ADMIN")) {
    return (
      <div>
        <PageHeader title={t("invoices.payments_title")} />
        <p className="rounded-xl bg-white p-6 shadow-sm border border-gray-100 text-gray-500">{t("invoices.payments_no_access")}</p>
      </div>
    );
  }
  const today = todayIso();
  const [invoices, files] = await Promise.all([listExportableInvoices(user.id), listPaymentFiles({ limit: 50, offset: 0 }, user.id)]);
  const allItems = await listPaymentFileItems(files.map((f) => f.id), user.id);
  return (
    <div>
      <PageHeader title={t("invoices.payments_title")} />
      <p className="mb-4 text-[13px] text-gray-500">{t("invoices.payments_intro")}</p>
      <PaymentExport
        invoices={invoices.map((i) => ({ ...i }))}
        files={files.map((f) => ({
          id: f.id,
          executionDate: f.executionDate,
          itemCount: f.itemCount,
          liveItemCount: f.liveItemCount,
          totalMinor: f.totalMinor,
          currency: f.currency,
          state: fileState(f),
          items: allItems.filter((i) => i.paymentFileId === f.id).map((i) => ({ id: i.id, number: i.invoiceNumber, supplierName: i.supplierName, amountMinor: i.amountMinor, released: i.releasedAt !== null, releaseReason: i.releaseReason })),
        }))}
        today={today}
        maxDate={addDaysIso(today, 365)}
      />
    </div>
  );
}
