import Link from "next/link";
import type { ContractTimeline } from "@/domain/contracts";
import { formatDate } from "@/lib/format";
import { enumLabel, t } from "@/lib/i18n";

const STYLES: Record<string, string> = {
  DRAFT: "bg-gray-50 text-gray-600",
  ACTIVE: "bg-[var(--pill-submitted-bg)] text-[var(--pill-submitted-ink)]",
  EXPIRING: "bg-amber-50 text-amber-700 ring-1 ring-amber-600/30",
  EXPIRED: "bg-red-50 text-red-700 ring-1 ring-red-600/30",
  TERMINATED: "bg-gray-50 text-gray-600",
};

/** The label carries the meaning; colour and the ring only reinforce it. */
export function ContractStatusPill({ status }: { status: string }) {
  return (
    <span className={`inline-flex items-center h-6 px-[9px] rounded-full text-[11.5px] leading-[15px] ${STYLES[status] ?? "bg-gray-50 text-gray-600"}`}>
      {enumLabel("contractStatus", status)}
    </span>
  );
}

export function daysText(days: number): string {
  if (days === 0) return t("contracts.due_today");
  return days > 0 ? t("contracts.days_left", { days }) : t("contracts.days_past", { days: -days });
}

export function NoticeBy({ timeline }: { timeline: Pick<ContractTimeline, "noticeDeadline" | "daysToDeadline"> }) {
  if (!timeline.noticeDeadline || timeline.daysToDeadline === null) return <span className="text-gray-500">-</span>;
  return (
    <div>
      <div className="whitespace-nowrap">{formatDate(timeline.noticeDeadline)}</div>
      <div className="text-xs text-gray-500">{daysText(timeline.daysToDeadline)}</div>
    </div>
  );
}

export function ContractLink({ id, children }: { id: string; children: React.ReactNode }) {
  return <Link href={`/contracts/${id}`} className="text-[var(--ink-primary)] font-medium hover:underline">{children}</Link>;
}
