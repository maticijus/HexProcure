import { test, expect, type Page } from "@playwright/test";
import { login, apiPost, dbQuery } from "./helpers";

interface Row { key: string; currency: string; receivedNotInvoicedMinor: number; openCommitmentMinor: number }

async function acmeRow(page: Page): Promise<Row> {
  const res = await page.request.get("/api/v1/analytics/accruals?groupBy=supplier");
  expect(res.status()).toBe(200);
  const { rows } = (await res.json()) as { rows: Row[] };
  return rows.find((r) => r.key === "Acme Office GmbH" && r.currency === "EUR") ?? {
    key: "Acme Office GmbH", currency: "EUR", receivedNotInvoicedMinor: 0, openCommitmentMinor: 0,
  };
}

test("order 4, receive 3, invoice 1: received-not-invoiced and open commitment move by the right amounts", async ({ browser }) => {
  test.setTimeout(120_000);
  const fiona = await browser.newPage();
  await login(fiona, "fiona@hexprocure.dev");
  const options = await fiona.request.get("/api/v1/meta/options").then((r) => r.json());
  const supplierId = options.suppliers.find((s: { name: string }) => s.name === "Acme Office GmbH").id as string;
  const costCenterId = options.costCenters.find((c: { name: string }) => c.name === "IT").id as string;
  const before = await acmeRow(fiona);

  const max = await browser.newPage();
  await login(max, "max@hexprocure.dev");
  const created = await apiPost(max, "/api/v1/requisitions", {
    supplierId, costCenterId, currency: "EUR",
    lines: [{ description: "Accrual widgets", quantity: 4, unitPriceMinor: 7_000 }],
  });
  expect(created.status()).toBe(201);
  const requisitionId = (await created.json()).id as string;
  expect((await apiPost(max, `/api/v1/requisitions/${requisitionId}/submit`)).ok()).toBeTruthy();
  const approval = (await dbQuery<{ id: string }>("SELECT id FROM approvals WHERE requisition_id = $1", [requisitionId])).rows[0];
  const admin = await browser.newPage();
  await login(admin, "admin@hexprocure.dev");
  expect((await apiPost(admin, `/api/v1/approvals/${approval.id}/decide`, { decision: "approve" })).ok()).toBeTruthy();
  await admin.close();
  const order = await apiPost(max, `/api/v1/requisitions/${requisitionId}/order`);
  expect(order.status()).toBe(201);
  const { purchaseOrderId } = await order.json();
  const poLineId = (await dbQuery<{ id: string }>("SELECT id FROM po_lines WHERE purchase_order_id = $1", [purchaseOrderId])).rows[0].id;

  const afterOrder = await acmeRow(fiona);
  expect(afterOrder.openCommitmentMinor - before.openCommitmentMinor).toBe(28_000);

  expect((await apiPost(max, `/api/v1/purchase-orders/${purchaseOrderId}/receipts`, { lines: [{ poLineId, quantityReceived: 3 }] })).status()).toBe(201);
  await max.close();

  const invoice = await apiPost(fiona, "/api/v1/invoices", {
    supplierId, purchaseOrderId, number: `ACC-${Date.now()}`,
    lines: [{ poLineId, quantity: 1, unitPriceMinor: 7_000 }],
  });
  expect(invoice.status()).toBe(201);
  const invoiceId = (await invoice.json()).id as string;
  const matched = await apiPost(fiona, `/api/v1/invoices/${invoiceId}/match`);
  expect((await matched.json()).status).toBe("MATCHED");

  const after = await acmeRow(fiona);
  expect(after.receivedNotInvoicedMinor - before.receivedNotInvoicedMinor).toBe(14_000);
  expect(after.openCommitmentMinor - before.openCommitmentMinor).toBe(7_000);

  await fiona.goto("/analytics?by=accruals");
  await expect(fiona.getByRole("heading", { name: "Received not invoiced and open commitments" })).toBeVisible();
  await expect(fiona.getByTestId("accrual-total-EUR")).toBeVisible();
  await expect(fiona.locator("tr", { hasText: "Acme Office GmbH" })).toBeVisible();
  await fiona.close();
});
