// Runs only with E2E_LOCALE=pirate (see playwright.config.ts): npm run test:e2e:pirate
import { test, expect, type Page } from "@playwright/test";
import { apiPost, createApprovedOrder, dbQuery, login } from "./helpers";

const RAW_KEY = /\b(?:admin|agent_tokens|analytics|approvals|attachments|common|dashboard|invoices|login|nav|poDocument|purchaseOrders|qbo|recurring|requisitions|suppliers|status|role|kind|cadence|entity|qboStatus|decision)\.[A-Za-z_]+\b/;
const PLACEHOLDER = /\{[A-Za-z_]+\}/;

let purchaseOrderId = "";
let requisitionId = "";
let invoiceId = "";
let supplierId = "";
let rfqId = "";
let contractId = "";
let draftContractId = "";
let categoryId = "";

test.beforeAll(async ({ browser }) => {
  const page = await browser.newPage();
  await login(page, "rita@hexprocure.dev");
  const options = await page.request.get("/api/v1/meta/options").then((r) => r.json());
  supplierId = options.suppliers.find((s: { name: string }) => s.name === "Acme Office GmbH").id;
  const costCenterId = options.costCenters.find((c: { name: string }) => c.name === "IT").id;

  // One order that reaches an invoice with a match exception, and one requisition left waiting for approval.
  const order = await createApprovedOrder(browser, supplierId, costCenterId);
  purchaseOrderId = order.purchaseOrderId;
  requisitionId = order.requisitionId;
  const waiting = await apiPost(page, "/api/v1/requisitions", {
    supplierId,
    costCenterId,
    currency: "EUR",
    lines: [{ description: "Rum, 12 barrels", quantity: 12, unitPriceMinor: 4_000 }],
  });
  await apiPost(page, `/api/v1/requisitions/${(await waiting.json()).id}/submit`);
  await page.close();

  const fiona = await browser.newPage();
  await login(fiona, "fiona@hexprocure.dev");
  const invoice = await apiPost(fiona, "/api/v1/invoices", {
    supplierId,
    purchaseOrderId,
    number: `PIRATE-${Date.now()}`,
    lines: [{ poLineId: order.poLineId, quantity: 2, unitPriceMinor: 16_000 }],
  });
  invoiceId = (await invoice.json()).id as string;
  await apiPost(fiona, `/api/v1/invoices/${invoiceId}/match`);
  await fiona.close();

  // Sourcing, contracts and categories fixtures.
  const max = await browser.newPage();
  await login(max, "max@hexprocure.dev");
  const rfq = await apiPost(max, "/api/v1/rfqs", {
    title: "Rum fer the long voyage",
    costCenterId,
    lines: [{ description: "Rum, 12 barrels", quantity: 12 }],
    supplierIds: [supplierId],
  });
  rfqId = (await rfq.json()).id as string;
  await apiPost(max, `/api/v1/rfqs/${rfqId}/send`);
  const detail = await max.request.get(`/api/v1/rfqs/${rfqId}`).then((r) => r.json());
  await apiPost(max, `/api/v1/rfqs/${rfqId}/quotes`, {
    supplierId,
    prices: [{ rfqLineId: detail.lines[0].id, unitPriceMinor: 3500 }],
  });
  await max.close();

  const ada = await browser.newPage();
  await login(ada, "admin@hexprocure.dev");
  const owner = (await dbQuery<{ id: string }>("SELECT id FROM users WHERE email = 'admin@hexprocure.dev'")).rows[0].id;
  const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
  await apiPost(ada, "/api/v1/categories/starter");
  const cats = await ada.request.get("/api/v1/categories").then((r) => r.json());
  categoryId = (Array.isArray(cats) ? cats : cats.items ?? cats.categories ?? cats.data)[0].id as string;
  await dbQuery(
    `INSERT INTO audit_events (entity_type, entity_id, action, actor_user_id, payload)
     SELECT 'requisition', gen_random_uuid(), 'SUBMITTED', id, $1::jsonb FROM users WHERE email = 'rita@hexprocure.dev'`,
    [JSON.stringify({ token: { id: "00000000-0000-0000-0000-000000000001", kind: "agent", label: "Rum Parrot" } })],
  );
  const base = { categoryId, supplierId, type: "SUPPLY", startDate: day(-300), autoRenew: false, ownerUserId: owner, costCenterId };
  const active = await apiPost(ada, "/api/v1/contracts", { ...base, title: "Standing rum supply", endDate: day(20), noticePeriodDays: 15 });
  contractId = (await active.json()).id as string;
  await apiPost(ada, `/api/v1/contracts/${contractId}/activate`);
  const draft = await apiPost(ada, "/api/v1/contracts", { ...base, title: "Hardtack framework", startDate: day(10), endDate: day(400), noticePeriodDays: 30 });
  draftContractId = (await draft.json()).id as string;
  await ada.close();
  for (const [name, id] of Object.entries({ rfqId, contractId, draftContractId, categoryId })) expect(id, `${name} fixture`).toMatch(/^[0-9a-f-]{36}$/);
});

async function expectPirate(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
  const text = await page.locator("body").innerText();
  expect(text, `${path} shows a raw key`).not.toMatch(RAW_KEY);
  expect(text, `${path} shows a {placeholder}`).not.toMatch(PLACEHOLDER);
  expect(text.trim().length, `${path} rendered nothing`).toBeGreaterThan(20);
}

test("html lang and login page speak pirate", async ({ page }) => {
  await page.goto("/login");
  await expect(page.locator("html")).toHaveAttribute("lang", "en-x-pirate");
  await expect(page.getByText("Procure-to-pay fer growing crews")).toBeVisible();
  await expect(page.getByRole("button", { name: "Come aboard" })).toBeVisible();
  await expectPirate(page, "/login");
});

test("nav, requisition list and a form speak pirate", async ({ page }) => {
  await login(page, "rita@hexprocure.dev");
  await expect(page.getByRole("link", { name: "Loot Requests" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Abandon ship" })).toBeVisible();
  await page.goto("/requisitions");
  await expect(page.getByRole("heading", { name: "Loot Requests (Requisitions)" })).toBeVisible();
  await expect(page.locator("tbody")).toContainText(/Sent aloft|Scribbled|Aye|Order hoisted/);
  await page.goto("/requisitions/new");
  await expect(page.getByRole("button", { name: "Chart the Request" })).toBeVisible();
  await expect(page.getByPlaceholder("What be ye buyin'?")).toBeVisible();
});

test("chrome is pirate, not English", async ({ page }) => {
  await login(page, "admin@hexprocure.dev");
  await page.goto("/dashboard");
  const text = await page.locator("body").innerText();
  for (const word of ["Crow's Nest", "Merchants", "Treasure Chests", "Parrot Tokens", "Request Loot", "Merchant Hunt", "Ship's Articles", "Cargo Holds", "Ship's Log"]) {
    expect(text.toLowerCase(), word).toContain(word.toLowerCase());
  }
  for (const english of ["Purchase Orders", "Suppliers", "Budgets", "Agent tokens", "New Requisition", "Sourcing", "Contracts", "Categories", "Audit log"]) {
    expect(text, `${english} should be pirate`).not.toContain(english);
  }
});

test("exception invoice shows the pirate sentence with formatted money", async ({ page }) => {
  await login(page, "fiona@hexprocure.dev");
  await page.goto(`/invoices/${invoiceId}`);
  await expect(page.getByText("Price be off from the order")).toBeVisible();
  await expect(page.getByText(/Invoiced €160\.00, order says €150\.00\. The price be off\./)).toBeVisible();
  await expect(page.getByText(/Invoiced €?\d[\d,.]* in total, but only .* received/).first()).toBeVisible();
});

test("every screen renders without raw keys or placeholders", async ({ page }) => {
  test.setTimeout(180_000);
  await login(page, "admin@hexprocure.dev");
  const paths = [
    "/dashboard",
    "/requisitions",
    "/requisitions/new",
    `/requisitions/${requisitionId}`,
    "/approvals",
    "/purchase-orders",
    `/purchase-orders/${purchaseOrderId}`,
    "/invoices",
    "/invoices/new",
    `/invoices/${invoiceId}`,
    "/suppliers",
    `/suppliers/${supplierId}`,
    "/sourcing",
    "/sourcing/new",
    `/sourcing/${rfqId}`,
    "/contracts",
    "/contracts/new",
    `/contracts/${contractId}`,
    `/contracts/${draftContractId}`,
    `/contracts/${draftContractId}/edit`,
    "/admin/categories",
    `/categories/${categoryId}`,
    "/admin/audit-log",
    "/analytics",
    "/recurring",
    "/attachments",
    "/admin/suppliers",
    "/admin/cost-centers",
    "/admin/budgets",
    "/admin/approval-rules",
    "/admin/agent-tokens",
  ];
  for (const path of paths) await expectPirate(page, path);
});
