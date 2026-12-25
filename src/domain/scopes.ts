export const SCOPES = [
  "requisitions:read",
  "requisitions:write",
  "purchase-orders:read",
  "purchase-orders:write",
  "receipts:write",
  "invoices:read",
  "invoices:write",
  "suppliers:read",
  "analytics:read",
  "sourcing:read",
  "sourcing:write",
  "sourcing:send",
  "contracts:read",
  "contracts:write",
  "master-data:write",
  "categories:read",
  "categories:write",
  "jobs:run",
] as const;

export type Scope = (typeof SCOPES)[number];

/** Stored on tokens that existed before scopes. Written only by the migration or
 *  by creating a plain user token; never accepted as input. Grants the owner's
 *  full role, exactly as before. */
export const LEGACY_FULL_SCOPE = "legacy:full";

export function isKnownScope(value: unknown): value is Scope {
  return typeof value === "string" && (SCOPES as readonly string[]).includes(value);
}

/** Read scope that covers each attachment entity type, for routes that list or open entities of a type picked at request time. */
export const ENTITY_READ_SCOPE = {
  requisition: "requisitions:read",
  purchase_order: "purchase-orders:read",
  invoice: "invoices:read",
  contract: "contracts:read",
} as const satisfies Record<string, Scope>;

/** Marks a route any valid token may call whatever its scopes: it returns only the caller's own metadata. */
const OWN_TOKEN = "own-token";

type RouteEntry = readonly [method: string, path: string, scope: Scope | typeof OWN_TOKEN | null];

const R = (method: string, path: string, scope: Scope | typeof OWN_TOKEN | null): RouteEntry => [method, path, scope];

/** HOW TO ADD A MODULE'S ROUTES. For each exported method of each new route.ts add one
 *  line R("METHOD", "/path/:id/action", scope) below, path relative to /api/v1 with
 *  every dynamic segment written as :id. Use the module's own read or write scope
 *  (add the scope to SCOPES first if it is missing), or null when no scoped token may
 *  ever call it (approvals, cancellations, governance, anything a human signs off).
 *  Keep reads on the read scope and everything else on the write scope. The test in
 *  scopes.test.ts walks src/app/api/v1 and fails until every route and method has a line.
 *
 *  Every API route and method, listed explicitly. A scope grants exactly the
 *  entries that name it; null means no scoped token may ever call it (human
 *  sign-offs such as approvals, invoice approval and PO cancellation; governance
 *  such as budgets and approval rules; auth, users, licence, integrations).
 *  A route missing here is denied, and domain/scopes.test.ts fails until it is
 *  listed, so a new route cannot inherit a scope by accident. */
export const ROUTE_SCOPES: readonly RouteEntry[] = [
  R("GET", "/analytics/accruals", "analytics:read"),
  R("GET", "/analytics/aging", "analytics:read"),
  R("GET", "/analytics/spend", "analytics:read"),
  R("GET", "/analytics/summary", "analytics:read"),
  R("GET", "/approval-rules", null),
  R("POST", "/approval-rules", null),
  R("GET", "/approval-rules/:id", null),
  R("PATCH", "/approval-rules/:id", null),
  R("POST", "/approval-rules/:id/archive", null),
  R("POST", "/approvals/:id/decide", null),
  R("GET", "/attachments", null),
  R("POST", "/attachments", null),
  R("GET", "/attachments/:id", null),
  R("DELETE", "/attachments/:id", null),
  R("POST", "/auth/login", null),
  R("POST", "/locale", null),
  R("POST", "/auth/logout", null),
  R("POST", "/auth/register", null),
  R("POST", "/auth/password-reset", null),
  R("POST", "/auth/password-reset/confirm", null),
  R("POST", "/auth/invitations/accept", null),
  R("GET", "/audit-log", null),
  R("GET", "/auth/tokens", null),
  R("GET", "/auth/tokens/:id/activity", null),
  R("GET", "/auth/tokens/me", OWN_TOKEN),
  R("POST", "/auth/tokens", null),
  R("DELETE", "/auth/tokens/:id", null),
  R("GET", "/budgets", null),
  R("POST", "/budgets", null),
  R("GET", "/budgets/:id", null),
  R("PATCH", "/budgets/:id", null),
  R("POST", "/budgets/:id/archive", null),
  R("GET", "/categories", "categories:read"),
  R("POST", "/categories", "categories:write"),
  R("GET", "/categories/:id", "categories:read"),
  R("PATCH", "/categories/:id", "categories:write"),
  R("POST", "/categories/:id/archive", "categories:write"),
  R("GET", "/categories/:id/suppliers", "categories:read"),
  R("POST", "/categories/:id/suppliers", "categories:write"),
  R("POST", "/categories/import", "categories:write"),
  R("POST", "/categories/starter", "categories:write"),
  R("GET", "/cost-centers", "requisitions:read"),
  R("POST", "/cost-centers", "master-data:write"),
  R("GET", "/cost-centers/:id", "requisitions:read"),
  R("PATCH", "/cost-centers/:id", "master-data:write"),
  R("POST", "/cost-centers/:id/archive", "master-data:write"),
  R("POST", "/cost-centers/import", "master-data:write"),
  R("POST", "/integrations/dispatch", "jobs:run"),
  R("GET", "/contracts", "contracts:read"),
  R("POST", "/contracts", "contracts:write"),
  R("GET", "/contracts/expiring", "contracts:read"),
  R("GET", "/contracts/:id", "contracts:read"),
  R("PATCH", "/contracts/:id", "contracts:write"),
  R("DELETE", "/contracts/:id", "contracts:write"),
  R("POST", "/contracts/:id/activate", null),
  R("POST", "/contracts/:id/renew", null),
  R("POST", "/contracts/:id/terminate", null),
  R("GET", "/integrations/qbo/callback", null),
  R("GET", "/integrations/qbo/connect", null),
  R("POST", "/integrations/qbo/disconnect", null),
  R("GET", "/integrations/qbo/status", null),
  R("GET", "/invoices", "invoices:read"),
  R("POST", "/invoices", "invoices:write"),
  R("GET", "/invoices/:id", "invoices:read"),
  R("PATCH", "/invoices/:id", null),
  R("POST", "/invoices/:id/approve", null),
  R("POST", "/invoices/:id/reject", null),
  R("POST", "/invoices/:id/resubmit", null),
  R("POST", "/invoices/:id/match", "invoices:write"),
  R("POST", "/invoices/:id/payment", null),
  R("DELETE", "/invoices/:id/payment", null),
  R("POST", "/invoices/extract", "invoices:write"),
  R("POST", "/invoices/import", "invoices:write"),
  R("POST", "/invoices/:id/void", null),
  R("GET", "/invoice-rules/templates", null),
  R("GET", "/invoice-rules/active", null),
  R("POST", "/invoice-rules/active", null),
  R("DELETE", "/invoice-rules/active", null),
  R("POST", "/invoice-rules/active/reset", null),
  R("PATCH", "/invoice-rules/active/rules/:id", null),
  R("POST", "/invoice-rules/active/rules/:id/reset", null),
  R("GET", "/license", null),
  R("GET", "/meta/entities", "requisitions:read"),
  R("GET", "/meta/options", "requisitions:read"),
  R("GET", "/order-templates", null),
  R("POST", "/order-templates", null),
  R("POST", "/order-templates/run", "jobs:run"),
  R("GET", "/payment-files", null),
  R("POST", "/payment-files", null),
  R("GET", "/payment-files/:id", null),
  R("GET", "/payment-files/:id/download", null),
  R("POST", "/payment-files/:id/cancel", null),
  R("POST", "/payment-files/:id/sent", null),
  R("POST", "/payment-files/:id/items/:id/release", null),
  R("GET", "/purchase-orders", "purchase-orders:read"),
  R("GET", "/purchase-orders/:id", "purchase-orders:read"),
  R("POST", "/purchase-orders/:id/cancel", null),
  R("GET", "/purchase-orders/:id/lines", "purchase-orders:read"),
  R("GET", "/purchase-orders/:id/pdf", "purchase-orders:read"),
  R("POST", "/purchase-orders/:id/receipts", "receipts:write"),
  R("POST", "/purchase-orders/:id/send", "purchase-orders:write"),
  R("GET", "/requisitions", "requisitions:read"),
  R("POST", "/requisitions", "requisitions:write"),
  R("GET", "/requisitions/:id", "requisitions:read"),
  R("GET", "/requisitions/:id/status", "requisitions:read"),
  R("POST", "/requisitions/:id/order", "purchase-orders:write"),
  R("POST", "/requisitions/:id/submit", "requisitions:write"),
  R("PATCH", "/requisitions/:id", null),
  R("POST", "/requisitions/:id/withdraw", null),
  R("POST", "/requisitions/:id/cancel", null),
  R("GET", "/rfqs", "sourcing:read"),
  R("POST", "/rfqs", "sourcing:write"),
  R("GET", "/rfqs/:id", "sourcing:read"),
  R("PATCH", "/rfqs/:id", "sourcing:write"),
  R("POST", "/rfqs/:id/award", "sourcing:write"),
  R("POST", "/rfqs/:id/cancel", "sourcing:write"),
  R("POST", "/rfqs/:id/close", "sourcing:write"),
  R("POST", "/rfqs/:id/quotes", "sourcing:write"),
  R("POST", "/rfqs/:id/quotes/:id/withdraw", "sourcing:write"),
  R("POST", "/rfqs/:id/send", "sourcing:send"),
  R("GET", "/suppliers", "suppliers:read"),
  R("POST", "/suppliers", "master-data:write"),
  R("GET", "/suppliers/:id", "suppliers:read"),
  R("PATCH", "/suppliers/:id", "master-data:write"),
  R("POST", "/suppliers/:id/archive", "master-data:write"),
  R("GET", "/suppliers/:id/bank-details", null),
  R("PUT", "/suppliers/:id/bank-details", null),
  R("POST", "/suppliers/:id/bank-details/confirm", null),
  R("POST", "/suppliers/import", "master-data:write"),
  R("POST", "/users/:id/invitation", null),
  R("POST", "/users/:id/sessions/revoke", null),
  R("GET", "/users", null),
  R("POST", "/users", null),
  R("PATCH", "/users/:id", null),
];

const segments = (path: string) => path.split("/").filter(Boolean);

/** Static segments beat :id, as in the Next router; -1 when the path does not match. */
function specificity(pattern: string[], actual: string[]): number {
  if (pattern.length !== actual.length) return -1;
  let literal = 0;
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] === actual[i]) literal++;
    else if (pattern[i] !== ":id") return -1;
  }
  return literal;
}

function findEntry(method: string, path: string): RouteEntry | null {
  const verb = method.toUpperCase() === "HEAD" ? "GET" : method.toUpperCase();
  const actual = segments(path);
  let best: RouteEntry | null = null;
  let bestScore = -1;
  for (const entry of ROUTE_SCOPES) {
    if (entry[0] !== verb) continue;
    const score = specificity(segments(entry[1]), actual);
    if (score > bestScore) {
      best = entry;
      bestScore = score;
    }
  }
  return best;
}

/** The path pattern of the entry a request matches. Holds no id, so it is safe to store. */
export function routePattern(method: string, path: string): string {
  return findEntry(method, path)?.[1] ?? "(unlisted)";
}

export function hasRouteEntry(method: string, path: string): boolean {
  return ROUTE_SCOPES.some(([m, p]) => m === method && p === path);
}

/** Scope a token needs for a request; `path` is relative to /api/v1. Null means
 *  no scope covers it and scoped tokens are refused. */
export function requiredScope(method: string, path: string): Scope | null {
  const scope = findEntry(method, path)?.[2] ?? null;
  return scope === OWN_TOKEN ? null : scope;
}

export function tokenAllows(scopes: readonly string[], method: string, path: string): boolean {
  if (scopes.includes(LEGACY_FULL_SCOPE)) return true;
  if (findEntry(method, path)?.[2] === OWN_TOKEN) return true;
  const needed = requiredScope(method, path);
  return needed !== null && scopes.includes(needed);
}
