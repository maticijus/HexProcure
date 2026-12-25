import { execSync } from "node:child_process";
import { readdirSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { test, expect, type Browser, type BrowserContext } from "@playwright/test";
import { PASSWORD, apiPost, dbQuery } from "./helpers";
import { runDemoSeed } from "../../src/lib/demo/demo-seed";

// The same tags and rule ids as the planning scan. The five ids are off by default in axe.
const AXE_OPTIONS = {
  runOnly: { type: "tag" as const, values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] },
  rules: Object.fromEntries(
    ["label-content-name-mismatch", "p-as-heading", "td-has-header", "table-fake-caption", "css-orientation-lock"].map((id) => [id, { enabled: true }]),
  ),
};

type Role = "signed out" | "admin" | "rita" | "max" | "fiona";
type Target = [role: Role, route: string];

const ids: Record<string, string> = {};

const PAGES: Target[] = [
  ["signed out", "/login"],
  ["signed out", "/forgot-password"],
  // The form shows for any token value; this one is a made-up word.
  ["signed out", "/reset-password#token=pineapple"],
  ["signed out", "/accept-invite#token=pineapple"],
  ...[
    "/dashboard", "/requisitions", "/requisitions/new", "/requisitions/:id", "/requisitions/:id/edit", "/approvals",
    "/purchase-orders", "/purchase-orders/:id", "/invoices", "/invoices/new", "/invoices/:id", "/invoices/payments",
    "/suppliers", "/suppliers/:id", "/contracts", "/contracts/new", "/contracts/:id", "/contracts/:id/edit",
    "/sourcing", "/sourcing/new", "/sourcing/:id", "/recurring", "/analytics", "/analytics/aging", "/attachments",
    "/categories/:id", "/admin/users", "/admin/suppliers", "/admin/cost-centers", "/admin/budgets",
    "/admin/approval-rules", "/admin/categories", "/admin/invoice-rules", "/admin/agent-tokens", "/admin/agent-tokens/:id",
    "/admin/audit-log",
  ].map((route): Target => ["admin", route]),
  ["rita", "/dashboard"],
  ["rita", "/requisitions/new"],
  ["max", "/approvals"],
  ["fiona", "/invoices"],
  ["fiona", "/invoices/payments"],
];

// Routes with no scan of their own: "/" only redirects.
const NOT_SCANNED = ["/"];

const contexts = new Map<Role, BrowserContext>();

async function contextFor(browser: Browser, role: Role, baseURL: string) {
  const known = contexts.get(role);
  if (known) return known;
  const context = await browser.newContext({ baseURL, viewport: { width: 1280, height: 900 } });
  if (role !== "signed out") {
    const res = await context.request.post("/api/v1/auth/login", {
      headers: { origin: baseURL },
      data: { email: `${role}@hexprocure.dev`, password: PASSWORD },
    });
    expect(res.ok(), `login ${role}`).toBe(true);
  }
  contexts.set(role, context);
  return context;
}

test.beforeAll(async () => {
  // The demo rows give every table and detail page something to show.
  // runDemoSeed wipes the database; global setup has already checked its name (assertE2eDatabase) and emptied it.
  await runDemoSeed({ password: PASSWORD });
});

test.afterAll(async () => {
  for (const context of contexts.values()) await context.close();
  // The later specs expect the plain e2e seed, not the demo rows.
  execSync("npx tsx scripts/e2e-seed.ts", { stdio: "inherit", env: process.env });
});

test("every listed page passes the automated check", async ({ browser, baseURL }) => {
  test.setTimeout(300_000);

  // The demo seed has no draft requisition, and only a draft opens the edit page.
  const admin = await contextFor(browser, "admin", baseURL!);
  const first = async (sql: string) => (await dbQuery<{ id: string }>(sql)).rows[0].id;
  const draft = await apiPost(await admin.newPage(), "/api/v1/requisitions", {
    supplierId: await first("SELECT id FROM suppliers ORDER BY name LIMIT 1"),
    costCenterId: await first("SELECT id FROM cost_centers ORDER BY name LIMIT 1"),
    currency: "EUR",
    lines: [{ description: "Scan draft line", quantity: 1, unitPriceMinor: 1_000 }],
  });
  expect(draft.status()).toBe(201);
  ids["/requisitions/:id/edit"] = (await draft.json()).id;
  ids["/requisitions/:id"] = await first(
    "SELECT r.id FROM requisitions r JOIN approvals a ON a.requisition_id = r.id WHERE a.decision IS NOT NULL ORDER BY a.decided_at DESC, r.id LIMIT 1",
  );
  ids["/purchase-orders/:id"] = await first("SELECT id FROM purchase_orders WHERE status <> 'CLOSED' LIMIT 1");
  ids["/invoices/:id"] = await first("SELECT id FROM invoices WHERE status = 'EXCEPTION' LIMIT 1");
  ids["/suppliers/:id"] = await first("SELECT id FROM suppliers ORDER BY name LIMIT 1");
  ids["/contracts/:id"] = await first("SELECT entity_id AS id FROM attachments WHERE entity_type = 'contract' LIMIT 1");
  ids["/contracts/:id/edit"] = ids["/contracts/:id"];
  ids["/sourcing/:id"] = await first("SELECT id FROM rfqs WHERE status <> 'DRAFT' LIMIT 1");
  ids["/categories/:id"] = await first("SELECT id FROM categories WHERE parent_id IS NULL ORDER BY name LIMIT 1");
  ids["/admin/agent-tokens/:id"] = await first("SELECT id FROM api_tokens WHERE kind = 'agent' ORDER BY created_at DESC LIMIT 1");

  const passed = new Set<string>();
  const incomplete = new Set<string>();
  let engine = "";
  let results = 0;
  for (const [role, route] of PAGES) {
    const path = route.replace(":id", ids[route] ?? "");
    const page = await (await contextFor(browser, role, baseURL!)).newPage();
    const response = await page.goto(path, { waitUntil: "networkidle" });
    expect(response?.status(), `${role} ${route}`).toBe(200);
    expect(new URL(page.url()).pathname, `${role} ${route}`).toBe(path.split("#")[0]);
    if (path.includes("#token=")) await expect(page.locator('input[type="password"]'), route).toBeVisible();
    const scan = await new AxeBuilder({ page }).options(AXE_OPTIONS).analyze();
    engine = `axe-core ${scan.testEngine.version}`;
    scan.passes.forEach((rule) => passed.add(rule.id));
    scan.incomplete.forEach((rule) => incomplete.add(rule.id));
    const found = scan.violations.map((v) => `${v.id}=${v.nodes.length}`).join(" ");
    console.log(`page ${role} ${route}: ${found || "no violations"}`);
    expect.soft(scan.violations.map((v) => ({ rule: v.id, targets: v.nodes.map((n) => n.target.join(" ")) })), `${role} ${route}`).toEqual([]);
    results++;
    await page.close();
  }
  console.log(`engine: ${engine}`);
  console.log(`page results: ${results}`);
  console.log(`rules passed (${passed.size}): ${[...passed].sort().join(", ")}`);
  console.log(`rules incomplete (${incomplete.size}): ${[...incomplete].sort().join(", ") || "none"}`);
});

test("every page file is in the list of scanned pages", () => {
  const files = readdirSync("src/app", { recursive: true, encoding: "utf8" }).filter((f) => /(^|\/)page\.tsx$/.test(f));
  const routes = files.map((f) => `/${f}`.replace(/\/page\.tsx$/, "").replace(/\/\([^)]+\)/g, "").replace(/\[(\w+)\]/g, ":$1") || "/");
  const listed = new Set([...PAGES.map(([, route]) => route.split("#")[0]), ...NOT_SCANNED]);
  expect(routes.filter((route) => !listed.has(route))).toEqual([]);
});
