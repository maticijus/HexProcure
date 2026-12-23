import { test, expect } from "@playwright/test";
import { login, dbQuery } from "./helpers";

const NUMBER = `CNI-${Date.now()}`;

test("fiona approves an invoice, credits part of it and reads the open amount", async ({ page }) => {
  await login(page, "fiona@hexprocure.dev");
  await page.goto("/invoices/new");
  await page.getByRole("button", { name: "Without purchase order" }).click();
  await page.getByLabel("Supplier").selectOption({ label: "Acme Office GmbH" });
  await page.getByLabel("Issue date").fill(new Date().toISOString().slice(0, 10));
  await page.getByLabel("Invoice number").fill(NUMBER);
  const line = page.getByRole("group", { name: "Line 1" });
  await line.getByLabel("Description").fill("Audit fee");
  await line.getByLabel("Unit price").fill("600.00");
  await line.getByLabel("Cost center").selectOption({ label: "IT" });
  await page.getByRole("button", { name: "Save invoice" }).click();
  await page.waitForURL(/\/invoices\/[0-9a-f-]{36}$/);
  // Fiona entered it, so Ada approves it; Fiona carries on.
  const invoiceUrl = page.url();
  await page.context().clearCookies();
  await login(page, "admin@hexprocure.dev");
  await page.goto(invoiceUrl);
  await page.getByRole("button", { name: "Approve invoice" }).click();
  await expect(page.getByTestId("status")).toHaveText("APPROVED");
  await page.context().clearCookies();
  await login(page, "fiona@hexprocure.dev");
  await page.goto(invoiceUrl);

  await page.getByRole("link", { name: "Create credit note" }).click();
  await page.getByLabel("Credit note number").fill(`${NUMBER}-CN`);
  await page.getByLabel("Unit price").fill("150.00");
  await page.getByRole("button", { name: "Save credit note" }).click();
  await page.waitForURL(/\/invoices\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { name: `Credit note ${NUMBER}-CN` })).toBeVisible();
  await expect(page.getByTestId("payment-status")).toHaveCount(0);
  await page.getByRole("button", { name: "Match" }).click();
  await expect(page.getByTestId("status")).toHaveText("MATCHED");
  // Fiona entered the credit note, so Ada approves it; Fiona carries on.
  const noteUrl = page.url();
  await page.context().clearCookies();
  await login(page, "admin@hexprocure.dev");
  await page.goto(noteUrl);
  await page.getByRole("button", { name: "Approve credit note" }).click();
  await expect(page.getByTestId("status")).toHaveText("APPROVED");
  await page.context().clearCookies();
  await login(page, "fiona@hexprocure.dev");
  await page.goto(noteUrl);

  await page.getByRole("link", { name: NUMBER, exact: true }).click();
  await page.waitForURL(invoiceUrl);
  await expect(page.getByTestId("credited")).toContainText("150.00");
  await expect(page.getByTestId("open-amount")).toContainText("450.00");

  const reserved = await dbQuery<{ total: number }>(
    `SELECT SUM(r.amount_minor)::int AS total FROM budget_reservations r
     JOIN invoices i ON i.id = r.invoice_id WHERE i.number IN ($1, $2)`,
    [NUMBER, `${NUMBER}-CN`],
  );
  expect(reserved.rows).toEqual([{ total: 45_000 }]);
});
