import { test, expect, type Page } from "@playwright/test";
import { login, apiPost, dbQuery } from "./helpers";

interface Aging {
  currencies: { currency: string; suppliers: { supplierName: string; d31_60: number }[] }[];
}

async function acme31to60(page: Page): Promise<number> {
  const res = await page.request.get("/api/v1/analytics/aging");
  expect(res.status()).toBe(200);
  const report = (await res.json()) as Aging;
  const eur = report.currencies.find((c) => c.currency === "EUR");
  return eur?.suppliers.find((s) => s.supplierName === "Acme Office GmbH")?.d31_60 ?? 0;
}

const daysBack = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

test("an approved invoice 45 days past due ages under 31 to 60 days and an approved credit note lowers it", async ({ browser }) => {
  test.setTimeout(120_000);
  const fiona = await browser.newPage();
  await login(fiona, "fiona@hexprocure.dev");
  const options = await fiona.request.get("/api/v1/meta/options").then((r) => r.json());
  const supplierId = options.suppliers.find((s: { name: string }) => s.name === "Acme Office GmbH").id as string;
  const costCenterId = options.costCenters.find((c: { name: string }) => c.name === "IT").id as string;
  const number = `AGE-${Date.now()}`;
  const before = await acme31to60(fiona);

  const created = await apiPost(fiona, "/api/v1/invoices", {
    supplierId,
    currency: "EUR",
    number,
    statedTaxMinor: 0,
    issueDate: daysBack(0),
    lines: [{ description: "Aging fee", costCenterId, quantity: 1, unitPriceMinor: 60_000 }],
  });
  expect(created.status()).toBe(201);
  const invoiceId = (await created.json()).id as string;
  await dbQuery("UPDATE invoices SET due_date = $1 WHERE id = $2", [daysBack(45), invoiceId]);
  await apiPost(fiona, `/api/v1/invoices/${invoiceId}/match`);
  const ada = await browser.newPage();
  await login(ada, "admin@hexprocure.dev");
  const ap = await apiPost(ada, `/api/v1/invoices/${invoiceId}/approve`);
  await ada.close();
  expect(ap.ok()).toBe(true);
  const afterInvoice = await acme31to60(fiona);
  expect(afterInvoice - before).toBe(60_000);

  await fiona.goto("/analytics/aging");
  await expect(fiona.getByTestId("aging-table").first()).toBeVisible();
  await expect(fiona.getByTestId("aging-row").filter({ hasText: "Acme Office GmbH" })).toHaveCount(1);

  const credit = await apiPost(fiona, "/api/v1/invoices", {
    kind: "CREDIT_NOTE",
    creditedInvoiceId: invoiceId,
    supplierId,
    currency: "EUR",
    number: `${number}-CN`,
    issueDate: daysBack(0),
    statedTaxMinor: 0,
    lines: [{ description: "Aging credit", costCenterId, quantity: 1, unitPriceMinor: 15_000 }],
  });
  expect(credit.status()).toBe(201);
  const creditId = (await credit.json()).id as string;
  await apiPost(fiona, `/api/v1/invoices/${creditId}/match`);
  const adaAgain = await browser.newPage();
  await login(adaAgain, "admin@hexprocure.dev");
  expect((await apiPost(adaAgain, `/api/v1/invoices/${creditId}/approve`)).ok()).toBe(true);
  await adaAgain.close();
  const status = await dbQuery<{ status: string }>("SELECT status FROM invoices WHERE id = $1", [creditId]);
  expect(status.rows[0].status).toBe("APPROVED");
  expect((await acme31to60(fiona)) - before).toBe(45_000);
});

test("a requester sees no aging table", async ({ page }) => {
  await login(page, "rita@hexprocure.dev");
  await page.goto("/analytics/aging");
  await expect(page.getByTestId("aging-table")).toHaveCount(0);
  await expect(page.getByText("The aging report is available to FINANCE and ADMIN roles.")).toBeVisible();
});
