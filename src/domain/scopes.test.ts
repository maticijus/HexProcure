import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { SCOPES, LEGACY_FULL_SCOPE, ROUTE_SCOPES, hasRouteEntry, isKnownScope, requiredScope, routePattern, tokenAllows } from "./scopes";

describe("scope list", () => {
  it("is the fixed list", () => {
    expect(SCOPES).toEqual([
      "requisitions:read", "requisitions:write", "purchase-orders:read", "purchase-orders:write",
      "receipts:write", "invoices:read", "invoices:write", "suppliers:read", "analytics:read",
      "sourcing:read", "sourcing:write", "sourcing:send", "contracts:read", "contracts:write", "master-data:write",
      "categories:read", "categories:write", "jobs:run",
    ]);
  });
  it("rejects unknown strings and the legacy marker", () => {
    expect(isKnownScope("requisitions:read")).toBe(true);
    expect(isKnownScope("requisitions:admin")).toBe(false);
    expect(isKnownScope(LEGACY_FULL_SCOPE)).toBe(false);
    expect(isKnownScope(42)).toBe(false);
  });
});

describe("requiredScope", () => {
  it.each([
    ["GET", "/requisitions", "requisitions:read"],
    ["HEAD", "/requisitions", "requisitions:read"],
    ["POST", "/requisitions", "requisitions:write"],
    ["POST", "/requisitions/abc/submit", "requisitions:write"],
    ["POST", "/rfqs/abc/send", "sourcing:send"],
    ["POST", "/rfqs/abc/close", "sourcing:write"],
    ["POST", "/requisitions/abc/order", "purchase-orders:write"],
    ["GET", "/purchase-orders/abc/pdf", "purchase-orders:read"],
    ["POST", "/purchase-orders/abc/send", "purchase-orders:write"],
    ["POST", "/purchase-orders/abc/receipts", "receipts:write"],
    ["GET", "/invoices/abc", "invoices:read"],
    ["POST", "/invoices/abc/match", "invoices:write"],
    ["GET", "/suppliers", "suppliers:read"],
    ["GET", "/suppliers/abc", "suppliers:read"],
    ["POST", "/suppliers", "master-data:write"],
    ["POST", "/suppliers/import", "master-data:write"],
    ["PATCH", "/cost-centers/abc", "master-data:write"],
    ["GET", "/cost-centers", "requisitions:read"],
    ["GET", "/meta/options", "requisitions:read"],
    ["GET", "/analytics/spend", "analytics:read"],
    ["GET", "/analytics/accruals", "analytics:read"],
    ["POST", "/integrations/dispatch", "jobs:run"],
    ["POST", "/order-templates/run", "jobs:run"],
  ])("%s %s -> %s", (method, path, scope) => {
    expect(requiredScope(method, path)).toBe(scope);
  });

  it.each([
    ["POST", "/approvals/abc/decide"],
    ["POST", "/invoices/abc/approve"],
    ["PATCH", "/invoices/abc"],
    ["POST", "/invoices/abc/payment"],
    ["DELETE", "/invoices/abc/payment"],
    ["POST", "/purchase-orders/abc/cancel"],
    ["PATCH", "/approval-rules/abc"],
    ["POST", "/budgets"],
    ["GET", "/budgets"],
    ["POST", "/auth/tokens"],
    ["GET", "/auth/tokens"],
    ["POST", "/users/abc/sessions/revoke"],
    ["GET", "/users"],
    ["POST", "/users"],
    ["PATCH", "/users/abc"],
    ["GET", "/license"],
    ["POST", "/attachments"],
    ["GET", "/nothing-here"],
    ["GET", ""],
    ["OPTIONS", "/requisitions"],
    ["DELETE", "/requisitions/abc"],
    ["POST", "/requisitions/abc/anything"],
    ["POST", "/invoices/abc/approve/extra"],
    ["GET", "/requisitions/abc/submit"],
  ])("%s %s has no scope (denied for scoped tokens)", (method, path) => {
    expect(requiredScope(method, path)).toBeNull();
  });

  it("every scope in the list is reachable through some route", () => {
    const used = new Set(ROUTE_SCOPES.map(([, , scope]) => scope));
    for (const scope of SCOPES.filter((x) => !/^(sourcing|contracts|categories)/.test(x))) {
      expect(used.has(scope)).toBe(true);
    }
  });
});

describe("route table covers every route in the app", () => {
  const root = join(process.cwd(), "src/app/api/v1");
  const METHODS = "GET|POST|PUT|PATCH|DELETE";

  function walk(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) return walk(full);
      return name === "route.ts" ? [full] : [];
    });
  }

  function methodsOf(source: string): string[] {
    const found = new Set<string>();
    for (const m of source.matchAll(new RegExp(`export (?:async )?function (${METHODS})\\b`, "g"))) found.add(m[1]);
    for (const m of source.matchAll(new RegExp(`export const (${METHODS})\\s*=`, "g"))) found.add(m[1]);
    for (const m of source.matchAll(/export const \{([^}]*)\}\s*=/g)) {
      for (const name of m[1].split(",")) if (new RegExp(`^(${METHODS})$`).test(name.trim())) found.add(name.trim());
    }
    return [...found];
  }

  const routes = walk(root).flatMap((file) => {
    const path = "/" + relative(root, file).replace(/\/route\.ts$/, "").replace(/\[[^\]]+\]/g, ":id");
    return methodsOf(readFileSync(file, "utf8")).map((method) => [method, path] as const);
  });

  it("finds the routes", () => {
    expect(routes.length).toBeGreaterThan(40);
  });

  it.each(routes)("%s %s has an explicit entry (a scope, or null for never)", (method, path) => {
    expect(hasRouteEntry(method, path)).toBe(true);
  });

  it("has no entry for a route that does not exist", () => {
    const real = new Set(routes.map(([m, p]) => `${m} ${p}`));
    for (const [method, path] of ROUTE_SCOPES.map(([m, p]) => [m, p] as const)) {
      expect(real.has(`${method} ${path}`), `${method} ${path}`).toBe(true);
    }
  });
});

describe("tokenAllows", () => {
  it("jobs:run reaches the two job routes and nothing else", () => {
    expect(tokenAllows(["jobs:run"], "POST", "/integrations/dispatch")).toBe(true);
    expect(tokenAllows(["jobs:run"], "POST", "/order-templates/run")).toBe(true);
    expect(tokenAllows(["jobs:run"], "GET", "/order-templates")).toBe(false);
    expect(tokenAllows(["jobs:run"], "POST", "/order-templates")).toBe(false);
    expect(tokenAllows(["jobs:run"], "GET", "/requisitions")).toBe(false);
    expect(tokenAllows(["jobs:run"], "GET", "/integrations/qbo/status")).toBe(false);
    const holders = ROUTE_SCOPES.filter(([, , scope]) => scope === "jobs:run").map(([m, p]) => `${m} ${p}`);
    expect(holders.sort()).toEqual(["POST /integrations/dispatch", "POST /order-templates/run"]);
  });
  it("legacy:full allows everything, including unmapped paths", () => {
    expect(tokenAllows([LEGACY_FULL_SCOPE], "POST", "/approvals/x/decide")).toBe(true);
  });
  it("needs the exact scope", () => {
    expect(tokenAllows(["requisitions:read"], "GET", "/requisitions")).toBe(true);
    expect(tokenAllows(["requisitions:read"], "POST", "/requisitions")).toBe(false);
    expect(tokenAllows([], "GET", "/requisitions")).toBe(false);
  });
  it("any valid token may read its own metadata, and nothing else under /auth", () => {
    expect(tokenAllows(["invoices:read"], "GET", "/auth/tokens/me")).toBe(true);
    expect(tokenAllows(["invoices:read"], "GET", "/auth/tokens")).toBe(false);
    expect(tokenAllows(["invoices:read"], "DELETE", "/auth/tokens/me")).toBe(false);
    expect(tokenAllows(["invoices:read"], "GET", "/auth/tokens/me/extra")).toBe(false);
    expect(requiredScope("GET", "/auth/tokens/me")).toBeNull();
  });
  it("requisition status needs requisitions:read", () => {
    expect(requiredScope("GET", "/requisitions/abc/status")).toBe("requisitions:read");
    expect(tokenAllows(["requisitions:write"], "GET", "/requisitions/abc/status")).toBe(false);
  });
  it("write does not imply read", () => {
    expect(tokenAllows(["invoices:write"], "GET", "/invoices")).toBe(false);
  });
  it("denies unmapped paths for scoped tokens", () => {
    expect(tokenAllows([...SCOPES], "POST", "/approvals/x/decide")).toBe(false);
    expect(tokenAllows([...SCOPES], "POST", "/invoices/x/approve")).toBe(false);
    expect(tokenAllows([...SCOPES], "PATCH", "/invoices/x")).toBe(false);
    expect(tokenAllows([...SCOPES], "POST", "/invoices/x/payment")).toBe(false);
    expect(tokenAllows([...SCOPES], "DELETE", "/invoices/x/payment")).toBe(false);
  });
});

describe("routePattern", () => {
  it("gives the pattern of the matched entry, never the ids of the request", () => {
    expect(routePattern("POST", "/approvals/abc/decide")).toBe("/approvals/:id/decide");
    expect(routePattern("GET", "/auth/tokens/abc/activity")).toBe("/auth/tokens/:id/activity");
    expect(routePattern("GET", "/invoices/extract")).toBe("/invoices/:id");
  });
  it("says (unlisted) when no entry matches", () => {
    expect(routePattern("GET", "/nothing-here")).toBe("(unlisted)");
    expect(routePattern("OPTIONS", "/requisitions")).toBe("(unlisted)");
    expect(routePattern("POST", "")).toBe("(unlisted)");
  });
  it("no scoped token may read the activity of a token", () => {
    expect(hasRouteEntry("GET", "/auth/tokens/:id/activity")).toBe(true);
    expect(requiredScope("GET", "/auth/tokens/abc/activity")).toBeNull();
  });
});
