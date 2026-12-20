import { test, expect } from "@playwright/test";
import { login, apiPost, createApprovedOrder, dbQuery } from "./helpers";

test("fiona rejects an invoice with an order and the order line is open again", async ({ browser }) => {
  test.setTimeout(120_000);
  const number = `OIR-${Date.now()}`;
  const fiona = await browser.newPage();
  await login(fiona, "fiona@hexprocure.dev");
  const options = await fiona.request.get("/api/v1/meta/options").then((r) => r.json());
  const supplierId = options.suppliers.find((s: { name: string }) => s.name === "Acme Office GmbH").id;
  const costCenterId = options.costCenters.find((c: { name: string }) => c.name === "IT").id;
  const { purchaseOrderId, poLineId } = await createApprovedOrder(browser, supplierId, costCenterId);

  const max = await browser.newPage();
  await login(max, "max@hexprocure.dev");
  expect((await apiPost(max, `/api/v1/purchase-orders/${purchaseOrderId}/receipts`, { lines: [{ poLineId, quantityReceived: 2 }] })).status()).toBe(201);
  await max.close();

  const created = await apiPost(fiona, "/api/v1/invoices", {
    supplierId,
    purchaseOrderId,
    number,
    lines: [{ poLineId, quantity: 2, unitPriceMinor: 15_000 }],
  });
  expect(created.status()).toBe(201);
  const invoiceId = (await created.json()).id as string;
  expect((await apiPost(fiona, `/api/v1/invoices/${invoiceId}/match`)).ok()).toBe(true);
  const invoiced = async () =>
    Number((await dbQuery<{ q: string }>(
      "SELECT COALESCE(SUM(il.quantity), 0) AS q FROM invoice_lines il JOIN invoices i ON i.id = il.invoice_id WHERE il.po_line_id = $1 AND i.status NOT IN ('REJECTED', 'VOIDED')",
      [poLineId],
    )).rows[0].q);
  expect(await invoiced()).toBe(2);

  await fiona.goto(`/invoices/${invoiceId}`);
  await fiona.getByTestId("reject-open").click();
  await fiona.getByTestId("reject-reason").fill("wrong price");
  await fiona.getByTestId("reject-confirm").click();
  await expect(fiona.getByTestId("status")).toHaveText("REJECTED");
  await expect(fiona.getByTestId("close-reason")).toHaveText("wrong price");
  await expect(fiona.getByRole("button", { name: "Reject" })).toHaveCount(0);

  await fiona.goto(`/purchase-orders/${purchaseOrderId}`);
  const row = fiona.getByRole("row").filter({ hasText: "E2E widgets" });
  await expect(row).toContainText("2");
  expect(await invoiced()).toBe(0);
  const api = await fiona.request.get(`/api/v1/purchase-orders/${purchaseOrderId}`).then((r) => r.json());
  expect(api.lines[0].quantityInvoiced).toBe(0);
});
