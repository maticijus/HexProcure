import { test, expect } from "@playwright/test";
import { login, dbQuery } from "./helpers";

const INVOICE_NO = `CAT-${Date.now()}`;

test("categories: starter tree, child, preferred supplier, categorised line to PO and spend", async ({ browser }) => {
  test.setTimeout(180_000);

  const ada = await browser.newPage();
  await login(ada, "admin@hexprocure.dev");
  await ada.goto("/admin/categories");
  await ada.getByRole("button", { name: "Load starter categories" }).click();
  await expect(ada.getByRole("status")).toContainText("Added 12");
  await expect(ada.getByRole("cell", { name: "IT hardware", exact: true })).toBeVisible();

  await ada.getByLabel("Name", { exact: true }).fill("Laptops");
  await ada.getByLabel("Parent category").selectOption({ label: "IT hardware" });
  await ada.getByRole("button", { name: "Add category" }).click();
  const laptops = ada.locator("tr", { hasText: "Laptops" });
  await expect(laptops).toBeVisible();

  await laptops.getByRole("link", { name: "Suppliers" }).click();
  await ada.getByLabel("Sells in this category: Acme Office GmbH").check();
  await ada.getByLabel("Preferred supplier: Acme Office GmbH").check();
  await ada.getByRole("button", { name: "Save suppliers" }).click();
  await expect(ada.getByRole("status")).toHaveText("Saved.");
  await ada.goto("/admin/categories");
  await expect(ada.locator("tr", { hasText: "Laptops" })).toContainText("Acme Office GmbH (preferred)");

  const contractTitle = `Laptop lease ${Date.now()}`;
  await ada.goto("/contracts/new");
  await ada.waitForLoadState("networkidle");
  await ada.getByLabel("Supplier").selectOption({ label: "Acme Office GmbH" });
  await ada.getByLabel("Title").fill(contractTitle);
  await ada.getByLabel("Owner").selectOption({ label: "Ada Admin" });
  await ada.getByLabel("Starts").fill("2026-01-01");
  await ada.getByLabel("Category (optional)").selectOption({ label: "Laptops" });
  await ada.getByRole("button", { name: "Save contract" }).click();
  await ada.waitForURL(/\/contracts\/[0-9a-f-]{36}$/);
  await expect(ada.getByTestId("contract-category")).toHaveText("Laptops");
  await ada.getByTestId("contract-category").click();
  await ada.waitForURL(/\/categories\/[0-9a-f-]{36}$/);
  await expect(ada.getByRole("heading", { name: "Laptops" })).toBeVisible();
  await expect(ada.getByTestId("category-contracts")).toContainText(contractTitle);
  await expect(ada.getByTestId("category-facts")).toContainText("Acme Office GmbH");
  await expect(ada.getByTestId("category-rfqs")).toContainText("No open RFQs under this category");
  await ada.close();

  const rita = await browser.newPage();
  await login(rita, "rita@hexprocure.dev");
  await rita.goto("/requisitions/new");
  await rita.getByLabel("Category").selectOption({ label: "Laptops" });
  await expect(rita.getByTestId("preferred-hint")).toContainText("Acme Office GmbH");
  await rita.getByLabel("Supplier").selectOption({ label: "Acme Office GmbH" });
  await expect(rita.getByTestId("preferred-hint")).toHaveCount(0);
  await expect(rita.locator("optgroup[label='IT hardware']")).toHaveCount(1);
  await rita.getByLabel("Cost Center").selectOption({ label: "IT" });
  await rita.getByLabel("Description").first().fill("Dev laptop");
  await rita.getByLabel("Quantity", { exact: true }).first().fill("1");
  await rita.getByLabel(/Unit Price/).first().fill("100.00");
  await rita.getByRole("button", { name: "Create Requisition" }).click();
  await rita.waitForURL("**/requisitions");
  await rita.locator("tr", { hasText: "Acme Office GmbH" }).first().getByRole("link", { name: "Acme Office GmbH" }).click();
  await rita.waitForURL(/\/requisitions\/[0-9a-f-]{36}$/);
  const requisitionId = rita.url().split("/").pop()!;
  await expect(rita.getByRole("cell", { name: "IT hardware / Laptops" })).toBeVisible();
  await rita.getByRole("button", { name: "Submit" }).click();
  await expect(rita.getByTestId("status")).toHaveText("SUBMITTED");
  await rita.close();

  const max = await browser.newPage();
  await login(max, "max@hexprocure.dev");
  await max.goto(`/requisitions/${requisitionId}`);
  await max.getByRole("button", { name: "Approve" }).click();
  await expect(max.getByTestId("status")).toHaveText("APPROVED");
  await max.getByRole("button", { name: "Create purchase order" }).click();
  await max.waitForURL(/\/purchase-orders\/[0-9a-f-]{36}$/);
  const poId = max.url().split("/").pop()!;
  await expect(max.getByRole("cell", { name: "IT hardware / Laptops" })).toBeVisible();
  await max.getByLabel(/Receive .*Dev laptop/).fill("1");
  await max.getByRole("button", { name: "Record receipt" }).click();
  await expect(max.getByTestId("status")).toHaveText("CLOSED");
  await max.close();

  const fiona = await browser.newPage();
  await login(fiona, "fiona@hexprocure.dev");
  await fiona.goto("/invoices/new");
  await fiona.getByLabel("Purchase order").selectOption(poId);
  await fiona.getByLabel("Invoice number").fill(INVOICE_NO);
  await fiona.getByRole("button", { name: "Save invoice" }).click();
  await fiona.waitForURL(/\/invoices\/[0-9a-f-]{36}$/);
  await fiona.getByRole("button", { name: "Match" }).click();
  await expect(fiona.getByTestId("status")).toHaveText("MATCHED");
  // Fiona entered the invoice, so Ada approves it.
  const invoiceUrl = fiona.url();
  const approver = await browser.newPage();
  await login(approver, "admin@hexprocure.dev");
  await approver.goto(invoiceUrl);
  await approver.getByRole("button", { name: "Approve invoice" }).click();
  await expect(approver.getByTestId("status")).toHaveText("APPROVED");
  await approver.close();

  await fiona.goto("/analytics?by=category");
  const topRow = fiona.getByRole("row", { name: /IT hardware/ });
  await expect(topRow).toContainText("100.00");
  await fiona.goto("/analytics?by=category&level=leaf");
  await expect(fiona.getByRole("row", { name: /IT hardware \/ Laptops/ })).toContainText("100.00");

  const supplier = await dbQuery<{ id: string }>("SELECT id FROM suppliers WHERE name = 'Acme Office GmbH'");
  await fiona.goto(`/suppliers/${supplier.rows[0].id}`);
  await expect(fiona.getByTestId("supplier-categories")).toContainText("IT hardware / Laptops (preferred)");

  await fiona.goto("/recurring");
  const tplName = `Cat tpl ${Date.now()}`;
  await fiona.getByLabel("Name").fill(tplName);
  await fiona.getByLabel("Supplier").selectOption({ label: "Acme Office GmbH" });
  await fiona.getByLabel("Cost center").selectOption({ label: "IT" });
  await fiona.getByLabel("Category").selectOption({ label: "Laptops" });
  await fiona.getByLabel("Line description").fill("Laptop lease");
  await fiona.getByLabel("Unit price (€)").fill("10.00");
  await fiona.getByRole("button", { name: "Create template" }).click();
  await expect(fiona.getByText("Template created ✓")).toBeVisible();
  const tpl = await dbQuery<{ name: string }>(
    "SELECT c.name FROM order_template_lines l JOIN order_templates t ON t.id = l.template_id JOIN categories c ON c.id = l.category_id WHERE t.name = $1",
    [tplName],
  );
  expect(tpl.rows[0].name).toBe("Laptops");
  await fiona.close();
});
