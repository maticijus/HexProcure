import { enumLabel, t } from "@/lib/i18n";

const PILL = "inline-block h-6 px-[9px] rounded-full text-[11.5px] leading-6 font-normal whitespace-nowrap lowercase first-letter:uppercase";
const PILL_BLUE = "bg-[var(--pill-submitted-bg)] text-[var(--pill-submitted-ink)]";
const PILL_PLAIN = "text-[var(--ink-muted)] !pl-0";
const PILL_GREY = "bg-[var(--bg-hover)] text-gray-600";
const PILL_WARN = "bg-[var(--warn-bg)] text-[var(--warn-ink)]";
const PILL_DANGER = "bg-[var(--danger-bg)] text-[var(--danger-ink)]";

const STATUS_STYLES: Record<string, string> = {
  SUBMITTED: PILL_BLUE,
  OPEN: PILL_BLUE,
  SENT: PILL_BLUE,
  PENDING: PILL_BLUE,
  APPROVED: PILL_PLAIN,
  MATCHED: PILL_PLAIN,
  PAID: PILL_PLAIN,
  SCHEDULED: PILL_BLUE,
  AWARDED: PILL_PLAIN,
  RECEIVED: PILL_PLAIN,
  ORDERED: PILL_PLAIN,
  CLOSED: PILL_PLAIN,
  DRAFT: PILL_GREY,
  WITHDRAWN: PILL_GREY,
  EXCEPTION: PILL_WARN,
  REJECTED: PILL_DANGER,
  CANCELLED: PILL_DANGER,
  VOIDED: PILL_DANGER,
};

export function StatusPill({ status }: { status: string }) {
  return <span className={`${PILL} ${STATUS_STYLES[status] ?? PILL_GREY}`}>{enumLabel("status", status)}</span>;
}

export function KindPill({ kind }: { kind: string }) {
  return <span className={`${PILL} ${kind === "CREDIT_NOTE" ? PILL_WARN : PILL_PLAIN}`}>{enumLabel("kind", kind)}</span>;
}

export const INPUT =
  "mt-1 w-full min-h-9 rounded-lg border border-[#8c8c8c] bg-white px-3 py-1.5 text-[13px] text-[var(--ink-primary)]";

export const TABLE_HEAD = "text-left text-xs font-normal text-gray-500 [&_th]:font-normal";

const BTN =
  "inline-flex items-center justify-center gap-2 h-9 px-3.5 rounded-full text-[13px] leading-[18px] font-medium whitespace-nowrap transition-colors disabled:opacity-50 disabled:pointer-events-none";

export const BTN_PRIMARY = `${BTN} bg-[var(--brand)] text-white hover:bg-[var(--brand-dark)]`;

export const BTN_SECONDARY = `${BTN} bg-white border border-gray-100 shadow-sm text-[var(--ink-primary)] hover:bg-gray-50 hover:border-gray-300`;

export const BTN_DANGER = `${BTN} bg-white border border-gray-100 shadow-sm text-red-700 hover:bg-red-50`;

export function PageHeader({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children?: React.ReactNode;
}) {
  return (
    <header className="page-header -mx-[var(--content-inset)] mb-6 min-h-16 bg-white border-b border-gray-100 px-[var(--content-inset)] py-3 flex items-center justify-between gap-4 flex-wrap">
      <div className="flex items-baseline gap-2.5 min-w-0 flex-wrap">
        <h1 className="m-0 text-xl leading-6 font-semibold tracking-[-0.4px] max-[960px]:text-[17px]">{title}</h1>
        {subtitle && <span className="text-[13px] leading-[18px] text-gray-500">{subtitle}</span>}
      </div>
      {children && <div className="flex items-center gap-2.5 shrink-0">{children}</div>}
    </header>
  );
}

export function Card({ title, children }: { title?: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl bg-white shadow-sm border border-gray-100 overflow-x-auto mb-6">
      {title && <h2 className="px-5 py-3.5 text-sm font-semibold border-b border-gray-100">{title}</h2>}
      {children}
    </section>
  );
}

export function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="text-xs text-gray-500">{label}</div>
      <div className="mt-1 text-[13px] font-medium">{children}</div>
    </div>
  );
}

export function ErrorNote({ message }: { message: string | null }) {
  return message ? <p className="rounded-lg bg-red-50 text-red-700 text-[13px] px-3 py-2">{message}</p> : null;
}

export function ActivePill({ archived }: { archived: boolean }) {
  return <span className={`${PILL} ${archived ? PILL_GREY : PILL_PLAIN}`}>{archived ? t("common.archived") : t("common.active")}</span>;
}
