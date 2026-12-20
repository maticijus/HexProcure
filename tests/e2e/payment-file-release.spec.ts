import { test, expect } from "@playwright/test";
import { login, dbQuery } from "./helpers";
import { testIban } from "../../src/lib/testing/iban";

const IBAN = testIban("DE", "000000000000000001");

let invoiceIdForCleanup: string | null = null;

// A failed run leaves no file row behind either: payment-file.spec.ts waits for the first file row after its export.
test.afterEach(async () => {
  if (!invoiceIdForCleanup) return;
  const files = (await dbQuery<{ payment_file_id: string }>("SELECT DISTINCT payment_file_id FROM payment_file_items WHERE invoice_id = $1", [invoiceIdForCleanup])).rows;
  for (const f of files) {
    await dbQuery("DELETE FROM payment_file_items WHERE payment_file_id = $1", [f.payment_file_id]);
    await dbQuery("DELETE FROM payment_files WHERE id = $1", [f.payment_file_id]);
  }
  invoiceIdForCleanup = null;
});

test("FINANCE marks a file as sent, cannot cancel it, and releases one invoice with a reason", async ({ browser }) => {
  test.setTimeout(120_000);
  const stamp = Date.now();
  const number = `PR-${stamp}`;
  // Rows are written straight into the tables: the approval path is not what this spec tests.
  const supplierId = (await dbQuery<{ id: string }>("INSERT INTO suppliers(name) VALUES ($1) RETURNING id", [`Release Probe ${stamp} GmbH`])).rows[0].id;
  const invoiceId = (
    await dbQuery<{ id: string }>("INSERT INTO invoices(supplier_id, currency, number, status, stated_tax_minor) VALUES ($1, 'EUR', $2, 'APPROVED', 0) RETURNING id", [supplierId, number])
  ).rows[0].id;
  await dbQuery("INSERT INTO invoice_lines(invoice_id, quantity, unit_price_minor) VALUES ($1, 1, 60000)", [invoiceId]);
  invoiceIdForCleanup = invoiceId;

  const fiona = await browser.newPage();
  await login(fiona, "fiona@hexprocure.dev");
  const origin = new URL(fiona.url()).origin;
  expect((await fiona.request.put(`/api/v1/suppliers/${supplierId}/bank-details`, { headers: { origin }, data: { iban: IBAN } })).status()).toBe(200);
  const ada = await browser.newPage();
  await login(ada, "admin@hexprocure.dev");
  expect((await ada.request.post(`/api/v1/suppliers/${supplierId}/bank-details/confirm`, { headers: { origin }, data: { iban: IBAN } })).status()).toBe(200);

  await fiona.goto("/invoices/payments");
  await fiona.getByTestId("payable-row").filter({ hasText: number }).getByRole("checkbox").check();
  await fiona.getByRole("button", { name: "Export payment file" }).click();
  const row = fiona.getByTestId("file-row").first();
  await expect(row.getByTestId("file-state")).toHaveText("Live");

  fiona.once("dialog", (d) => d.accept());
  await row.getByRole("button", { name: "Mark as sent to the bank" }).click();
  await expect(fiona.getByText("Payment file marked as sent.")).toBeVisible();
  await expect(row.getByTestId("file-state")).toHaveText("Sent");
  await expect(row.getByRole("button", { name: "Cancel file" })).toHaveCount(0);
  await expect(row.getByRole("button", { name: "Mark as sent to the bank" })).toHaveCount(0);

  await fiona.goto(`/invoices/${invoiceId}`);
  await expect(fiona.getByTestId("payment-status")).toHaveText("SCHEDULED");
  await expect(fiona.getByTestId("open-amount")).toContainText("600.00");
  await expect(fiona.getByTestId("open-gross")).toContainText("600.00");

  await fiona.goto("/invoices/payments");
  const details = fiona.getByTestId("file-items").first();
  await details.locator("summary").click();
  const item = details.getByTestId("file-item").filter({ hasText: number });
  await item.getByTestId("release-reason").fill("returned by the bank");
  fiona.once("dialog", (d) => d.accept());
  await item.getByTestId("release-submit").click();
  await expect(fiona.getByText("Invoice released.")).toBeVisible();
  await fiona.goto("/invoices/payments");
  await fiona.getByTestId("file-items").first().locator("summary").click();
  await expect(fiona.getByTestId("file-items").first()).toContainText("Released: returned by the bank");
  await expect(fiona.getByTestId("file-row").first().getByTestId("file-state")).toHaveText("Sent");

  await fiona.goto(`/invoices/${invoiceId}`);
  await expect(fiona.getByTestId("payment-status")).toHaveText("UNPAID");
});

test("a REQUESTER sees no payment file controls", async ({ browser }) => {
  const rita = await browser.newPage();
  await login(rita, "rita@hexprocure.dev");
  await rita.goto("/invoices/payments");
  await expect(rita.getByText("Payment files are for FINANCE and ADMIN users only.")).toBeVisible();
  await expect(rita.getByRole("button", { name: "Mark as sent to the bank" })).toHaveCount(0);
});
