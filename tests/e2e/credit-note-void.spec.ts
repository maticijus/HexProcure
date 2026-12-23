import { test, expect } from "@playwright/test";
import { login } from "./helpers";

const NUMBER = `CNV-${Date.now()}`;

test("fiona enters a credit note, admin approves it, fiona voids it with a reason and the invoice has its open amount back", async ({ page, browser }) => {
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
  const invoiceUrl = page.url();

  const other = await browser.newContext();
  const adminPage = await other.newPage();
  await login(adminPage, "admin@hexprocure.dev");
  await adminPage.goto(invoiceUrl);
  await adminPage.getByRole("button", { name: "Approve invoice" }).click();
  await expect(adminPage.getByTestId("status")).toHaveText("APPROVED");

  await page.reload();

  await page.getByRole("link", { name: "Create credit note" }).click();
  await page.getByLabel("Credit note number").fill(`${NUMBER}-CN`);
  await page.getByLabel("Unit price").fill("150.00");
  await page.getByRole("button", { name: "Save credit note" }).click();
  await page.waitForURL(/\/invoices\/[0-9a-f-]{36}$/);
  await page.getByRole("button", { name: "Match" }).click();
  await expect(page.getByTestId("status")).toHaveText("MATCHED");
  const noteUrl = page.url();

  // Fiona entered the credit note, so Ada approves it, and the approver cannot void it.
  await adminPage.goto(noteUrl);
  await adminPage.getByRole("button", { name: "Approve credit note" }).click();
  await expect(adminPage.getByTestId("status")).toHaveText("APPROVED");
  await expect(adminPage.getByRole("button", { name: "Void credit note" })).toHaveCount(0);

  await page.reload();
  await page.getByLabel("Reason for the void").fill("entered twice");
  await page.getByRole("button", { name: "Void credit note" }).click();
  await expect(page.getByTestId("status")).toHaveText("VOIDED");
  await expect(page.getByTestId("close-reason")).toHaveText("entered twice");
  await expect(page.getByRole("button", { name: "Void credit note" })).toHaveCount(0);

  await page.goto(invoiceUrl);
  await expect(page.getByTestId("open-amount")).toContainText("600.00");
  await other.close();
});
