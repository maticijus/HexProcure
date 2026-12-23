import Link from "next/link";
import { notFound } from "next/navigation";
import { ContractForm } from "@/components/ContractForm";
import { isUuid } from "@/lib/ids";
import { getContract } from "@/lib/services/contracts";
import { contractFormOptions } from "@/lib/services/contract-options";
import { getCurrentUser } from "@/lib/session";
import { t } from "@/lib/i18n";
import { PageHeader } from "@/components/ui";
import { resolveLocale } from "@/lib/i18n/request";

export const dynamic = "force-dynamic";

export default async function EditContractPage({ params }: { params: Promise<{ id: string }> }) {
  await resolveLocale();
  const { id } = await params;
  const user = await getCurrentUser();
  if (!user || !isUuid(id) || (user.role !== "ADMIN" && user.role !== "FINANCE")) notFound();
  const contract = await getContract(id).catch(() => null);
  if (!contract || contract.status === "TERMINATED") notFound();
  return (
    <div>
      <PageHeader title={t("contracts.edit_contract_title")} />
      <Link href={`/contracts/${id}`} className="mb-4 block w-fit text-[13px] text-gray-500 hover:underline">{contract.number}</Link>
      <ContractForm contractId={id} initial={contract} limited={contract.status === "ACTIVE"} {...await contractFormOptions()} />
    </div>
  );
}
