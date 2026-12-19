import { test, expect, type Page } from "@playwright/test";
import { login, apiPost, dbQuery } from "./helpers";
import { testIban } from "../../src/lib/testing/iban";

const IBAN = testIban("DE", "000000000000000001");

async function approvedInvoice(page: Page, supplierName: string, number: string) {
  const supplierId = (await dbQuery<{ id: string }>("INSERT INTO suppliers(name) VALUES ($1) RETURNING id", [supplierName])).rows[0].id;
  const options = await page.request.get("/api/v1/meta/options").then((r) => r.json());
  const costCenterId = options.costCenters.find((c: { name: string }) => c.name === "IT").id as string;
  const created = await apiPost(page, "/api/v1/invoices", {
    supplierId,
    currency: "EUR",
    number,
    statedTaxMinor: 0,
    issueDate: new Date().toISOString().slice(0, 10),
    lines: [{ description: "Pay probe", costCenterId, quantity: 1, unitPriceMinor: 60_000 }],
  });
  expect(created.status()).toBe(201);
  const invoiceId = (await created.json()).id as string;
  await apiPost(page, `/api/v1/invoices/${invoiceId}/match`);
  const ada = await page.context().browser()!.newPage();
  await login(ada, "admin@hexprocure.dev");
  const approved = await apiPost(ada, `/api/v1/invoices/${invoiceId}/approve`);
  const approvedText = await approved.text();
  await ada.close();
  expect(approvedText).toContain("APPROVED");
  return { supplierId, invoiceId };
}

test("FINANCE exports an invoice to a payment file, sees it SCHEDULED, downloads and cancels the file", async ({ browser }) => {
  test.setTimeout(120_000);
  const stamp = Date.now();
  const number = `PF-${stamp}`;
  const fiona = await browser.newPage();
  await login(fiona, "fiona@hexprocure.dev");
  const { supplierId, invoiceId } = await approvedInvoice(fiona, `Pay Probe ${stamp} GmbH`, number);
  const origin = new URL(fiona.url()).origin;

  expect((await fiona.request.put(`/api/v1/suppliers/${supplierId}/bank-details`, { headers: { origin }, data: { iban: IBAN } })).status()).toBe(200);
  const ada = await browser.newPage();
  await login(ada, "admin@hexprocure.dev");
  const confirm = await ada.request.post(`/api/v1/suppliers/${supplierId}/bank-details/confirm`, { headers: { origin }, data: { iban: IBAN } });
  expect(confirm.status()).toBe(200);

  await fiona.goto("/invoices/payments");
  await fiona.getByTestId("payable-row").filter({ hasText: number }).getByRole("checkbox").check();
  await fiona.getByRole("button", { name: "Export payment file" }).click();
  await expect(fiona.getByTestId("file-row").first()).toBeVisible();

  await fiona.goto(`/invoices/${invoiceId}`);
  await expect(fiona.getByTestId("payment-status")).toHaveText("SCHEDULED");
  await expect(fiona.getByRole("button", { name: "Mark paid" })).toBeVisible();

  await fiona.goto("/invoices/payments");
  const [download] = await Promise.all([fiona.waitForEvent("download"), fiona.getByRole("link", { name: "Download" }).first().click()]);
  const text = await (await import("node:fs/promises")).readFile((await download.path())!, "utf8");
  expect(text.startsWith("<?xml")).toBe(true);
  expect(text).toContain("urn:iso:std:iso:20022:tech:xsd:pain.001.001.09");

  fiona.once("dialog", (d) => d.accept());
  await fiona.getByRole("button", { name: "Cancel file" }).first().click();
  await expect(fiona.getByText("Payment file cancelled.")).toBeVisible();
  await fiona.goto(`/invoices/${invoiceId}`);
  await expect(fiona.getByTestId("payment-status")).toHaveText("UNPAID");
});

test("an invoice of a supplier with unconfirmed bank details has no checkbox", async ({ browser }) => {
  test.setTimeout(120_000);
  const stamp = Date.now();
  const number = `PU-${stamp}`;
  const fiona = await browser.newPage();
  await login(fiona, "fiona@hexprocure.dev");
  const { supplierId } = await approvedInvoice(fiona, `Unconfirmed ${stamp} GmbH`, number);
  const origin = new URL(fiona.url()).origin;
  expect((await fiona.request.put(`/api/v1/suppliers/${supplierId}/bank-details`, { headers: { origin }, data: { iban: IBAN } })).status()).toBe(200);

  await fiona.goto("/invoices/payments");
  const row = fiona.getByTestId("payable-row").filter({ hasText: number });
  await expect(row).toContainText("not confirmed");
  await expect(row.getByRole("checkbox")).toHaveCount(0);
});
