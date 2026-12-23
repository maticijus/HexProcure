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
  // one empty call copies every due template, so no body cap and no rate limit bounds it
  ["POST", "/api/v1/order-templates/run"],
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

/** Largest body of a mutating request in the demo. With the rate limit it bounds what one address can store
 *  in a minute. It does not bound the size of the database: that grows until the next reset. */
export const DEMO_MAX_BODY_BYTES = 32 * 1024;
/** The same for a recurring order template, whose short lines take the most room for their size. */
const DEMO_TEMPLATE_BODY_BYTES = 8 * 1024;

/** The four routes that take a file, each with the cap it has itself. This file reaches the browser, so the
 *  numbers are written here and mode.test.ts compares them with the routes. */
export const DEMO_FILE_BODY_BYTES: Record<string, number> = {
  "/api/v1/invoices/import": 10 * 1024 * 1024 + 64 * 1024,
  "/api/v1/suppliers/import": 1024 * 1024,
  "/api/v1/cost-centers/import": 1024 * 1024,
  "/api/v1/categories/import": 1024 * 1024,
};

const isTemplate = (pathname: string) => segments(pathname)?.slice(0, 3).join("/") === "api/v1/order-templates";

const fileRoute = (method: string, pathname: string) => {
  const path = segments(pathname);
  return method === "POST" && path ? Object.keys(DEMO_FILE_BODY_BYTES).find((route) => matches(path, route)) : undefined;
};

/** Refuses a body by its headers, before anything reads it. A request with neither header has no body. */
export function demoBodyRefusal(method: string, pathname: string, headers: Headers): { status: number; message: string } | null {
  if (["GET", "HEAD", "OPTIONS"].includes(method)) return null;
  const length = headers.get("content-length");
  if (headers.has("transfer-encoding") || (length !== null && !/^\d+$/.test(length))) {
    return { status: 411, message: "Content-Length is required" };
  }
  const route = fileRoute(method, pathname);
  const cap = route ? DEMO_FILE_BODY_BYTES[route] : isTemplate(pathname) ? DEMO_TEMPLATE_BODY_BYTES : DEMO_MAX_BODY_BYTES;
  return Number(length) > cap ? { status: 413, message: `The demo takes at most ${cap / 1024} KiB in this request` } : null;
}

/** The file imports stay on, and so does the purchase order PDF. Both keep the one process busy,
 *  so the demo limits them harder, and a CSV import most: each one writes up to 2000 rows. */
export const isDemoImport = (method: string, pathname: string): boolean => fileRoute(method, pathname) !== undefined;
export const DEMO_IMPORT_PER_MIN = 10;
const DEMO_CSV_IMPORT_PER_MIN = 2;
export const DEMO_PDF_PER_MIN = 5;

/** Calls a minute the demo allows on a route, at most. */
export function demoLimit(method: string, pathname: string): number {
  if (isDemoImport(method, pathname)) {
    return fileRoute(method, pathname) === "/api/v1/invoices/import" ? DEMO_IMPORT_PER_MIN : DEMO_CSV_IMPORT_PER_MIN;
  }
  const path = segments(pathname);
  const isPdf = (method === "GET" || method === "HEAD") && path !== null && matches(path, "/api/v1/purchase-orders/*/pdf");
  return isPdf ? DEMO_PDF_PER_MIN : Infinity;
}
