import { test, expect } from "@playwright/test";
import { login, dbQuery } from "./helpers";

const NUMBER = `NPO-${Date.now()}`;

test("fiona enters an invoice without a purchase order, approves it and reads APPROVED", async ({ page }) => {
  await login(page, "fiona@hexprocure.dev");
  await page.goto("/invoices/new");
  await page.getByRole("button", { name: "Without purchase order" }).click();
  await page.getByLabel("Supplier").selectOption({ label: "Acme Office GmbH" });
  await page.getByLabel("Issue date").fill(new Date().toISOString().slice(0, 10));
  await page.getByLabel("Invoice number").fill(NUMBER);

  const first = page.getByRole("group", { name: "Line 1" });
  await first.getByLabel("Description").fill("Audit fee");
  await first.getByLabel("Unit price").fill("600.00");
  await first.getByLabel("Cost center").selectOption({ label: "IT" });
  await page.getByRole("button", { name: "Add line" }).click();
  const second = page.getByRole("group", { name: "Line 2" });
  await second.getByLabel("Description").fill("Campaign");
  await second.getByLabel("Unit price").fill("200.00");
  await second.getByLabel("Cost center").selectOption({ label: "Marketing" });
  await page.getByRole("button", { name: "Save invoice" }).click();

  await page.waitForURL(/\/invoices\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId("status")).toHaveText("MATCHED");
  await expect(page.getByText("No purchase order")).toBeVisible();
  await expect(page.getByRole("cell", { name: "Marketing" })).toBeVisible();

  // EUR 800 is above the MANAGER band, so FINANCE holds the only step.
  // Fiona entered it, so Ada approves it.
  const invoiceUrl = page.url();
  await page.context().clearCookies();
  await login(page, "admin@hexprocure.dev");
  await page.goto(invoiceUrl);
  await page.getByRole("button", { name: "Approve invoice" }).click();
  await expect(page.getByTestId("status")).toHaveText("APPROVED");
  await expect(page.getByRole("cell", { name: "Ada Admin" })).toBeVisible();

  const reserved = await dbQuery<{ name: string; amount_minor: number }>(
    `SELECT cc.name, r.amount_minor FROM budget_reservations r
     JOIN budgets b ON b.id = r.budget_id JOIN cost_centers cc ON cc.id = b.cost_center_id
     JOIN invoices i ON i.id = r.invoice_id WHERE i.number = $1 ORDER BY cc.name`,
    [NUMBER],
  );
  expect(reserved.rows).toEqual([
    { name: "IT", amount_minor: 60_000 },
    { name: "Marketing", amount_minor: 20_000 },
  ]);
});
