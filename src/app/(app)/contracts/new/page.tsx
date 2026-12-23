import Link from "next/link";
import { notFound } from "next/navigation";
import { ContractForm } from "@/components/ContractForm";
import { contractFormOptions } from "@/lib/services/contract-options";
import { getCurrentUser } from "@/lib/session";
import { t } from "@/lib/i18n";
import { PageHeader } from "@/components/ui";
import { resolveLocale } from "@/lib/i18n/request";

export const dynamic = "force-dynamic";

export default async function NewContractPage() {
  await resolveLocale();
  const user = await getCurrentUser();
  if (!user || (user.role !== "ADMIN" && user.role !== "FINANCE")) notFound();
  return (
    <div>
      <PageHeader title={t("contracts.new_contract_title")} />
      <Link href="/contracts" className="mb-4 block w-fit text-[13px] text-gray-500 hover:underline">{t("contracts.back")}</Link>
      <ContractForm {...await contractFormOptions()} />
    </div>
  );
}
