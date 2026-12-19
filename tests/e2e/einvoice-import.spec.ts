import { readFileSync } from "node:fs";
import path from "node:path";
import { test, expect, type Page } from "@playwright/test";
import { login, dbQuery, apiPost, createApprovedOrder } from "./helpers";

const NUMBER = `EIN-${Date.now()}`;
const fixture = (name: string) =>
  readFileSync(path.join(__dirname, "../../src/lib/einvoice/__fixtures__", name), "utf8");

async function masterData(page: Page) {
  const options = await page.request.get("/api/v1/meta/options").then((r) => r.json());
  const byName = (rows: { id: string; name: string }[], name: string) => rows.find((r) => r.name === name)!.id;
  return { supplierId: byName(options.suppliers, "Acme Office GmbH"), costCenterId: byName(options.costCenters, "IT") };
}

async function importFile(page: Page, name: string, xml: string) {
  await page.goto("/invoices/new");
  await page.getByLabel("Import e-invoice (XML)").setInputFiles({ name, mimeType: "text/xml", buffer: Buffer.from(xml) });
  await expect(page.getByTestId("einvoice-summary")).toContainText("Nothing is saved yet");
}

test("fiona imports an e-invoice without an order, saves it and finds the file attached", async ({ page }) => {
  await login(page, "fiona@hexprocure.dev");
  const xml = fixture("ubl-invoice-no-order.xml")
    .replace("FX-2026-002", NUMBER)
    .replace("Lantern Works Ltd", "Acme Office GmbH");
  await importFile(page, `${NUMBER}.xml`, xml);

  await expect(page.getByLabel("Supplier")).toHaveValue(/[0-9a-f-]{36}/);
  await expect(page.getByLabel("Invoice number")).toHaveValue(NUMBER);
  await expect(page.getByLabel("Issue date")).toHaveValue("2026-11-02");
  const first = page.getByRole("group", { name: "Line 1" });
  await expect(first.getByLabel("Description")).toHaveValue("Desk lamp");
  await expect(first.getByLabel("Unit price")).toHaveValue("12.50");
  for (const name of ["Line 1", "Line 2"]) {
    const costCenter = page.getByRole("group", { name }).getByLabel("Cost center");
    await expect(costCenter).toHaveValue("");
    await costCenter.selectOption({ label: "IT" });
  }
  const before = await dbQuery("SELECT 1 FROM invoices WHERE number = $1", [NUMBER]);
  expect(before.rowCount).toBe(0);

  await page.getByRole("button", { name: "Save invoice" }).click();
  await page.waitForURL(/\/invoices\/[0-9a-f-]{36}$/);
  await page.goto("/attachments");
  await expect(page.getByText(`${NUMBER}.xml`)).toBeVisible();
  const saved = await dbQuery<{ due_date: string }>("SELECT due_date::text FROM invoices WHERE number = $1", [NUMBER]);
  expect(saved.rows).toEqual([{ due_date: "2026-11-30" }]);
});

test("a credit note with an unknown reference offers no save before an invoice is picked", async ({ page }) => {
  await login(page, "fiona@hexprocure.dev");
  await importFile(page, "credit.xml", fixture("ubl-credit-note.xml").replace("FX-2026-001", `${NUMBER}-NONE`));
  await expect(page.getByLabel("Invoice to credit")).toHaveValue("");
  await expect(page.getByText(`Reference in the file: ${NUMBER}-NONE`)).toBeVisible();
  await expect(page.getByRole("button", { name: /Save/ })).toHaveCount(0);
});

test("a file whose lines are all left out shows an empty line that cannot be saved", async ({ page }) => {
  await login(page, "fiona@hexprocure.dev");
  const xml = fixture("ubl-invoice-no-order.xml").replace(/(<cbc:LineExtensionAmount currencyID="EUR">)(50\.00|190\.0000)/g, "$1-$2");
  await importFile(page, "negative.xml", xml);
  const description = page.getByRole("group", { name: "Line 1" }).getByLabel("Description");
  await expect(description).toHaveValue("");
  await page.getByRole("button", { name: "Save invoice" }).click();
  await expect(page).toHaveURL(/\/invoices\/new$/);
});

test("a file that names an order fills the order form and saves its dates", async ({ page, browser }) => {
  await login(page, "fiona@hexprocure.dev");
  const { supplierId, costCenterId } = await masterData(page);
  const { purchaseOrderId } = await createApprovedOrder(browser, supplierId, costCenterId);
  const xml = fixture("ubl-invoice.xml")
    .replace("FX-2026-001", `${NUMBER}-PO`)
    .replace("11111111-2222-4333-8444-555555555555", purchaseOrderId)
    .replace("Desk lamp", "E2E widgets");
  await importFile(page, "order.xml", xml);

  await expect(page.getByLabel("Purchase order")).toHaveValue(purchaseOrderId);
  const line = page.getByRole("group", { name: "E2E widgets" });
  await expect(line.getByLabel("Quantity")).toHaveValue("4");
  await expect(line.getByLabel("Unit price")).toHaveValue("12.50");
  await expect(page.getByText("were not added: 1")).toBeVisible();
  await expect(page.getByText("The file names another supplier than the purchase order.")).toBeVisible();
  await page.getByRole("button", { name: "Save invoice" }).click();

  await page.waitForURL(/\/invoices\/[0-9a-f-]{36}$/);
  const saved = await dbQuery(
    "SELECT purchase_order_id, issue_date::text, due_date::text FROM invoices WHERE number = $1",
    [`${NUMBER}-PO`],
  );
  expect(saved.rows).toEqual([{ purchase_order_id: purchaseOrderId, issue_date: "2026-11-02", due_date: "2026-11-30" }]);
});

test("a credit note file lands on the invoice it names and saves against it", async ({ page }) => {
  await login(page, "fiona@hexprocure.dev");
  const { supplierId, costCenterId } = await masterData(page);
  const created = await apiPost(page, "/api/v1/invoices", {
    supplierId,
    currency: "EUR",
    // Today: the approval reserves budget in the month of this date.
    issueDate: new Date().toISOString().slice(0, 10),
    number: `${NUMBER}-BILL`,
    lines: [{ description: "Desk lamp", quantity: 4, unitPriceMinor: 15_000, costCenterId }],
  });
  const billed = (await created.json()).id as string;
  const ada = await page.context().browser()!.newPage();
  await login(ada, "admin@hexprocure.dev");
  const approved = await apiPost(ada, `/api/v1/invoices/${billed}/approve`);
  await ada.close();
  expect(approved.ok()).toBe(true);
  const xml = fixture("ubl-credit-note.xml")
    .replace("FX-CN-007", `${NUMBER}-CN`)
    .replace("FX-2026-001", `${NUMBER}-BILL`)
    .replace("Lantern Works Ltd", "Acme Office GmbH");
  await importFile(page, "credit.xml", xml);

  await expect(page.getByLabel("Invoice to credit")).toHaveValue(billed);
  await expect(page.getByLabel("Credit note number")).toHaveValue(`${NUMBER}-CN`);
  await expect(page.getByLabel("Quantity")).toHaveValue("1");
  await expect(page.getByLabel("Unit price")).toHaveValue("150.00");
  await page.getByRole("button", { name: "Save credit note" }).click();

  await page.waitForURL(/\/invoices\/[0-9a-f-]{36}$/);
  const saved = await dbQuery("SELECT kind::text, credited_invoice_id FROM invoices WHERE number = $1", [`${NUMBER}-CN`]);
  expect(saved.rows).toEqual([{ kind: "CREDIT_NOTE", credited_invoice_id: billed }]);
});

test("a failed attach says the invoice was saved and nothing else", async ({ page }) => {
  await login(page, "fiona@hexprocure.dev");
  await page.route("**/api/v1/attachments", (route) =>
    route.fulfill({ status: 500, json: { error: { code: "INTERNAL", message: "Internal server error" } } }),
  );
  const xml = fixture("ubl-invoice-no-order.xml")
    .replace("FX-2026-002", `${NUMBER}-NOFILE`)
    .replace("Lantern Works Ltd", "Acme Office GmbH");
  await importFile(page, "unattached.xml", xml);
  for (const name of ["Line 1", "Line 2"]) {
    await page.getByRole("group", { name }).getByLabel("Cost center").selectOption({ label: "IT" });
  }
  await page.getByRole("button", { name: "Save invoice" }).click();

  await expect(page.getByText("The invoice was saved, but the original file was not attached.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Open the invoice" })).toHaveAttribute("href", /\/invoices\/[0-9a-f-]{36}$/);
  await expect(page.getByText("Nothing is saved yet")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Save/ })).toHaveCount(0);
});
