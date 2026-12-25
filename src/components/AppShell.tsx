"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { enumLabel, t, type PlainKey } from "@/lib/i18n";
import { LocaleSwitch } from "@/components/LocaleSwitch";
import { BrandMark, NAV_ICONS, SignOutIcon } from "@/components/NavIcons";

const NAV: { href: string; label: PlainKey }[] = [
  { href: "/dashboard", label: "nav.dashboard" },
  { href: "/requisitions", label: "nav.requisitions" },
  { href: "/approvals", label: "nav.approvals" },
  { href: "/sourcing", label: "sourcing.nav" },
  { href: "/purchase-orders", label: "nav.purchase_orders" },
  { href: "/analytics", label: "nav.analytics" },
  { href: "/invoices", label: "nav.invoices" },
  { href: "/recurring", label: "nav.recurring" },
  { href: "/attachments", label: "nav.attachments" },
  { href: "/suppliers", label: "nav.suppliers" },
  { href: "/contracts", label: "nav.contracts" },
];

const ADMIN_NAV: { href: string; label: PlainKey; roles: string[] }[] = [
  { href: "/admin/suppliers", label: "nav.manage_suppliers", roles: ["ADMIN", "FINANCE"] },
  { href: "/admin/cost-centers", label: "nav.cost_centers", roles: ["ADMIN"] },
  { href: "/admin/categories", label: "categories.nav_label", roles: ["ADMIN"] },
  { href: "/admin/budgets", label: "nav.budgets", roles: ["ADMIN", "FINANCE"] },
  { href: "/admin/approval-rules", label: "nav.approval_rules", roles: ["ADMIN"] },
  { href: "/admin/invoice-rules", label: "nav.invoice_rules", roles: ["ADMIN", "FINANCE"] },
  { href: "/admin/users", label: "nav.users", roles: ["ADMIN"] },
  { href: "/admin/agent-tokens", label: "nav.agent_tokens", roles: ["ADMIN"] },
  { href: "/admin/audit-log", label: "nav.audit_log", roles: ["ADMIN"] },
];

const LINK =
  "group flex items-center gap-[11px] h-[38px] px-2.5 rounded-[10px] text-[13.5px] leading-[18px] font-medium transition-colors hover:bg-[var(--bg-hover)] max-[960px]:w-10 max-[960px]:px-0 max-[960px]:justify-center";
const ACTIVE_LINK = "bg-[var(--bg-hover)] text-[var(--ink-active)] [&>svg]:text-[var(--brand-active)]";
const IDLE_LINK = "text-[var(--ink-secondary)]";

function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join("");
}

export default function AppShell({
  user,
  ownsAgentToken,
  children,
}: {
  user: { name: string; role: string };
  ownsAgentToken: boolean;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const adminLinks = ADMIN_NAV.filter((item) => item.roles.includes(user.role) || (ownsAgentToken && item.href === "/admin/agent-tokens"));

  async function logout() {
    await fetch("/api/v1/auth/logout", { method: "POST" });
    router.push("/login");
    router.refresh();
  }

  function navLink(item: { href: string; label: PlainKey }) {
    const active = pathname.startsWith(item.href);
    return (
      <li key={item.href}>
        <Link
          href={item.href}
          title={t(item.label)}
          aria-current={active ? "page" : undefined}
          className={`${LINK} ${active ? ACTIVE_LINK : IDLE_LINK}`}
        >
          {NAV_ICONS[item.href]}
          <span className="max-[960px]:sr-only">{t(item.label)}</span>
        </Link>
      </li>
    );
  }

  return (
    <div className="flex min-h-screen w-full">
      <aside
        style={{ width: "var(--sidebar-w)" }}
        className="shrink-0 bg-white border-r border-[var(--border-subtle)] flex flex-col px-3.5 py-4 max-[960px]:px-2.5 max-[960px]:items-center"
      >
        <Link href="/dashboard" className="flex items-center gap-[9px] px-1.5 mb-[26px] max-[960px]:px-0 max-[960px]:justify-center">
          <BrandMark className="w-[34px] h-[38px] shrink-0" />
          <span className="text-base leading-5 font-bold tracking-[-0.3px] max-[960px]:sr-only">HexProcure</span>
        </Link>
        <nav>
          <ul className="flex flex-col gap-1">{NAV.map(navLink)}</ul>
          {adminLinks.length > 0 && (
            <>
              <div className="mt-7 mb-3 ml-2.5 text-xs leading-4 font-semibold max-[960px]:sr-only">{t("nav.admin")}</div>
              <ul className="flex flex-col gap-1 max-[960px]:mt-7">{adminLinks.map(navLink)}</ul>
            </>
          )}
        </nav>
        <div className="mt-auto pt-4 border-t border-[var(--border-subtle)] flex flex-col gap-2.5">
          <div className="flex items-center gap-2.5 max-[960px]:hidden">
            <div
              aria-hidden
              className="size-[34px] rounded-full bg-[var(--avatar-bg)] text-[var(--avatar-ink)] text-xs font-semibold tracking-[-0.2px] flex items-center justify-center shrink-0"
            >
              {initials(user.name)}
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-[13px] leading-[18px] font-semibold truncate">{user.name}</div>
              <div className="text-xs leading-4 text-[var(--ink-muted)] mt-0.5">{enumLabel("role", user.role)}</div>
            </div>
          </div>
          <LocaleSwitch compact />
          <button
            onClick={logout}
            title={t("nav.sign_out")}
            className="inline-flex items-center gap-2 w-full h-8 px-2.5 max-[960px]:w-10 max-[960px]:px-0 max-[960px]:justify-center rounded-lg text-xs leading-4 font-medium text-[var(--ink-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] transition-colors"
          >
            <SignOutIcon />
            <span className="max-[960px]:sr-only">{t("nav.sign_out")}</span>
          </button>
        </div>
      </aside>
      <main className="flex-1 min-w-0 flex flex-col px-[var(--content-inset)] pb-10">{children}</main>
    </div>
  );
}
