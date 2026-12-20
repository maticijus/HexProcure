import { test, expect } from "@playwright/test";
import { login, apiPost, createApprovedOrder } from "./helpers";

const NUMBER = `PAY-${Date.now()}`;

test("fiona approves an invoice, sets terms, marks it paid and reads the status on both pages", async ({ browser }) => {
  test.setTimeout(120_000);

  const fiona = await browser.newPage();
  await login(fiona, "fiona@hexprocure.dev");
  const options = await fiona.request.get("/api/v1/meta/options").then((r) => r.json());
  const supplierId = options.suppliers.find((s: { name: string }) => s.name === "Acme Office GmbH").id;
  const costCenterId = options.costCenters.find((c: { name: string }) => c.name === "IT").id;
  const { purchaseOrderId, poLineId } = await createApprovedOrder(browser, supplierId, costCenterId);

  const max = await browser.newPage();
  await login(max, "max@hexprocure.dev");
  const receipt = await apiPost(max, `/api/v1/purchase-orders/${purchaseOrderId}/receipts`, { lines: [{ poLineId, quantityReceived: 2 }] });
  expect(receipt.status()).toBe(201);
  await max.close();

  const created = await apiPost(fiona, "/api/v1/invoices", {
    supplierId,
    purchaseOrderId,
    number: NUMBER,
    lines: [{ poLineId, quantity: 2, unitPriceMinor: 15_000 }],
  });
  expect(created.status()).toBe(201);
  const invoiceId = (await created.json()).id as string;
  expect((await apiPost(fiona, `/api/v1/invoices/${invoiceId}/match`)).ok()).toBe(true);
  const ada = await browser.newPage();
  await login(ada, "admin@hexprocure.dev");
  expect((await apiPost(ada, `/api/v1/invoices/${invoiceId}/approve`)).ok()).toBe(true);
  await ada.close();

  await fiona.goto(`/invoices/${invoiceId}`);
  await expect(fiona.getByTestId("payment-status")).toHaveText("UNPAID");
  await fiona.getByLabel("Issue date").fill("2026-12-01");
  await fiona.getByLabel("Payment terms (days)").fill("30");
  await fiona.getByRole("button", { name: "Save terms" }).click();
  await expect(fiona.getByTestId("due-date")).toHaveText("31 Dec 2026");

  await fiona.getByLabel("Due date").fill("2027-01-15");
  await fiona.getByRole("button", { name: "Save terms" }).click();
  await expect(fiona.getByTestId("due-date")).toHaveText("15 Jan 2027");
  await fiona.getByRole("button", { name: "Save terms" }).click();
  await fiona.reload();
  await expect(fiona.getByTestId("due-date")).toHaveText("15 Jan 2027");
  await expect(fiona.getByTestId("terms-days")).toHaveText("30");

  await fiona.getByRole("button", { name: "Mark paid" }).click();
  await expect(fiona.getByTestId("payment-status")).toHaveText("PAID");
  await expect(fiona.getByTestId("paid-on")).not.toHaveText("Not set");
  await expect(fiona.getByRole("button", { name: "Mark paid" })).toHaveCount(0);

  await fiona.goto("/invoices");
  await expect(fiona.getByRole("columnheader", { name: "Payment status" })).toBeVisible();
  const row = fiona.locator("tr", { hasText: NUMBER });
  await expect(row.getByTestId("payment-status")).toHaveText("PAID");
  await expect(row.getByTestId("due-date")).toHaveText("15 Jan 2027");

  await fiona.goto(`/invoices/${invoiceId}`);
  await fiona.getByRole("button", { name: "Undo payment" }).click();
  await expect(fiona.getByTestId("payment-status")).toHaveText("UNPAID");
  await expect(fiona.getByTestId("paid-on")).toHaveText("Not set");
  await fiona.close();
});

test("a requester sees the payment status column", async ({ browser }) => {
  const rita = await browser.newPage();
  await login(rita, "rita@hexprocure.dev");
  await rita.goto("/invoices");
  await expect(rita.getByRole("columnheader", { name: "Payment status" })).toBeVisible();
  await rita.close();
});
