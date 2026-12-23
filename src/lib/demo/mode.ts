/** Demo mode. The one place that reads the switch. It only refuses and hides, it opens nothing.
 *  Read at run time on the server: one build serves both modes. */
export const isDemo = (env: Record<string, string | undefined> = process.env): boolean => env.HEXPROCURE_DEMO === "1";

/** The four users of scripts/seed-demo.ts and the public password the demo stack seeds them with. */
export const DEMO_LOGINS = [
  { email: "rita@hexprocure.dev", role: "REQUESTER" },
  { email: "max@hexprocure.dev", role: "MANAGER" },
  { email: "fiona@hexprocure.dev", role: "FINANCE" },
  { email: "admin@hexprocure.dev", role: "ADMIN" },
] as const;
export const DEMO_PASSWORD = "password123";

/** What a demo visitor may not do. `*` is one path segment. */
export const DEMO_DENY = [
  // attachment upload
  ["POST", "/api/v1/attachments"],
  // API tokens
  ["POST", "/api/v1/auth/tokens"],
  ["DELETE", "/api/v1/auth/tokens/*"],
  // self-registration, passwords, invitations and user administration
  ["POST", "/api/v1/auth/register"],
  ["POST", "/api/v1/auth/password-reset"],
  ["POST", "/api/v1/auth/password-reset/confirm"],
  ["POST", "/api/v1/auth/invitations/accept"],
  ["POST", "/api/v1/users"],
  ["PATCH", "/api/v1/users/*"],
  ["POST", "/api/v1/users/*/invitation"],
  ["POST", "/api/v1/users/*/sessions/revoke"],
  // OCR and LLM extraction
  ["POST", "/api/v1/invoices/extract"],
  // outbound mail, QuickBooks and the connectors
  ["POST", "/api/v1/purchase-orders/*/send"],
  ["GET", "/api/v1/integrations/qbo/connect"],
  ["GET", "/api/v1/integrations/qbo/callback"],
  ["POST", "/api/v1/integrations/qbo/disconnect"],
  ["POST", "/api/v1/integrations/dispatch"],
] as const;

// Segment by segment, so an encoded slash stays inside its segment. Null: the path cannot be decoded.
function segments(pathname: string): string[] | null {
  try {
    return pathname.split("/").filter(Boolean).map((s) => decodeURIComponent(s).toLowerCase());
  } catch {
    return null;
  }
}

const matches = (path: string[], pattern: string) => {
  const want = pattern.split("/").filter(Boolean);
  return want.length === path.length && want.every((s, i) => s === "*" || s === path[i]);
};

export function isDemoRefused(method: string, pathname: string): boolean {
  const verb = method === "HEAD" ? "GET" : method.toUpperCase(); // the router answers HEAD with GET
  const path = segments(pathname);
  if (!path) return true;
  return DEMO_DENY.some(([m, pattern]) => m === verb && matches(path, pattern));
}

/** The e-invoice import stays on. It reads the file synchronously, so the demo limits it harder. */
export function isDemoImport(method: string, pathname: string): boolean {
  const path = segments(pathname);
  return method === "POST" && path !== null && matches(path, "/api/v1/invoices/import");
}
export const DEMO_IMPORT_PER_MIN = 10;
