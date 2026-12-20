const STROKE = {
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.5,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": true,
  className: "size-[18px] shrink-0",
} as const;

const DOC = "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z";

export const NAV_ICONS: Record<string, React.ReactNode> = {
  "/dashboard": (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden className="size-[18px] shrink-0">
      <polygon points="12,2 21,7 21,17 12,22 3,17 3,7" fill="currentColor" />
    </svg>
  ),
  "/requisitions": (
    <svg {...STROKE}>
      <path d={DOC} />
      <polyline points="14 3 14 8 19 8" />
      <line x1="9" y1="13" x2="15" y2="13" />
      <line x1="9" y1="17" x2="13" y2="17" />
    </svg>
  ),
  "/approvals": (
    <svg {...STROKE}>
      <rect x="5" y="4" width="14" height="17" rx="2" />
      <path d="M9 4V3h6v1" />
      <polyline points="9 13 11 15 15 11" />
    </svg>
  ),
  "/sourcing": (
    <svg {...STROKE}>
      <line x1="14" y1="6" x2="18" y2="10" />
      <line x1="9" y1="11" x2="13" y2="15" />
      <line x1="11" y1="13" x2="5" y2="19" />
      <line x1="14" y1="20" x2="20" y2="20" />
    </svg>
  ),
  "/purchase-orders": (
    <svg {...STROKE}>
      <rect x="2" y="6" width="13" height="10" rx="1" />
      <path d="M15 10h4l3 3v3h-7" />
      <circle cx="7" cy="18" r="2" />
      <circle cx="18" cy="18" r="2" />
    </svg>
  ),
  "/analytics": (
    <svg {...STROKE}>
      <line x1="6" y1="19" x2="6" y2="13" />
      <line x1="12" y1="19" x2="12" y2="7" />
      <line x1="18" y1="19" x2="18" y2="10" />
    </svg>
  ),
  "/invoices": (
    <svg {...STROKE}>
      <rect x="5" y="3" width="14" height="18" rx="2" />
      <path d="M14 9.5a3 3 0 1 0 0 5" />
      <line x1="9" y1="11" x2="13" y2="11" />
      <line x1="9" y1="13" x2="13" y2="13" />
    </svg>
  ),
  "/recurring": (
    <svg {...STROKE}>
      <polyline points="17 2 21 6 17 10" />
      <path d="M3 11V9a3 3 0 0 1 3-3h15" />
      <polyline points="7 22 3 18 7 14" />
      <path d="M21 13v2a3 3 0 0 1-3 3H3" />
    </svg>
  ),
  "/attachments": (
    <svg {...STROKE}>
      <path d="M21 11.5l-8.5 8.5a5 5 0 0 1-7-7l9.2-9.2a3.3 3.3 0 0 1 4.6 4.6l-8.5 8.5a1.6 1.6 0 0 1-2.3-2.3L16 7" />
    </svg>
  ),
  "/suppliers": (
    <svg {...STROKE}>
      <rect x="4" y="3" width="16" height="18" rx="1" />
      <line x1="9" y1="7" x2="9" y2="7.01" />
      <line x1="15" y1="7" x2="15" y2="7.01" />
      <line x1="9" y1="11" x2="9" y2="11.01" />
      <line x1="15" y1="11" x2="15" y2="11.01" />
      <path d="M10 21v-4h4v4" />
    </svg>
  ),
  "/contracts": (
    <svg {...STROKE}>
      <path d={DOC} />
      <polyline points="14 3 14 8 19 8" />
      <path d="M9 16c1.5-1.5 2.5 1 4-1" />
    </svg>
  ),
  "/admin/suppliers": (
    <svg {...STROKE}>
      <ellipse cx="12" cy="6" rx="7" ry="3" />
      <path d="M5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6" />
      <path d="M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6" />
    </svg>
  ),
  "/admin/cost-centers": (
    <svg {...STROKE}>
      <circle cx="12" cy="12" r="8" />
      <circle cx="12" cy="12" r="4" />
      <circle cx="12" cy="12" r="1" fill="currentColor" />
    </svg>
  ),
  "/admin/categories": (
    <svg {...STROKE}>
      <path d="M20 12l-8 8-9-9V4h7l10 8z" />
      <circle cx="7.5" cy="7.5" r="1" fill="currentColor" />
    </svg>
  ),
  "/admin/budgets": (
    <svg {...STROKE}>
      <rect x="3" y="6" width="18" height="13" rx="2" />
      <path d="M16 12h5" />
      <circle cx="16" cy="12" r="1" fill="currentColor" />
    </svg>
  ),
  "/admin/invoice-rules": (
    <svg {...STROKE}>
      <path d="M5 4h14v16H5z" />
      <path d="M9 9l2 2 4-4" />
      <line x1="9" y1="15" x2="15" y2="15" />
    </svg>
  ),
  "/admin/approval-rules": (
    <svg {...STROKE}>
      <line x1="4" y1="7" x2="20" y2="7" />
      <circle cx="9" cy="7" r="2" fill="#ffffff" />
      <line x1="4" y1="17" x2="20" y2="17" />
      <circle cx="15" cy="17" r="2" fill="#ffffff" />
    </svg>
  ),
  "/admin/agent-tokens": (
    <svg {...STROKE}>
      <circle cx="8" cy="15" r="4" />
      <path d="M11 12l9-9" />
      <path d="M17 6l2 2" />
    </svg>
  ),
  "/admin/audit-log": (
    <svg {...STROKE}>
      <circle cx="12" cy="12" r="9" />
      <polyline points="12 7 12 12 15 14" />
    </svg>
  ),
};

export function BrandMark({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 34 38" fill="none" aria-hidden>
      <polygon points="17,1 33,10 33,28 17,37 1,28 1,10" fill="#4C9BE8" />
      <path d="M11.5 11.5V26.5M22.5 11.5V26.5M11.5 19H22.5" stroke="#06192E" strokeWidth="3.4" strokeLinecap="round" />
    </svg>
  );
}

export function SignOutIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
      <polyline points="16 17 21 12 16 7" />
      <line x1="21" y1="12" x2="9" y2="12" />
    </svg>
  );
}
