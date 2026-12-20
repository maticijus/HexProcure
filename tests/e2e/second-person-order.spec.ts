import { test, expect } from "@playwright/test";
import { login, apiPost, createApprovedOrder } from "./helpers";

test("fiona enters an order invoice and ada approves it", async ({ browser }) => {
  test.setTimeout(120_000);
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
    number: `SPO-${Date.now()}`,
    lines: [{ poLineId, quantity: 2, unitPriceMinor: 15_000 }],
  });
  expect(created.status()).toBe(201);
  const invoiceId = (await created.json()).id as string;
  expect((await apiPost(fiona, `/api/v1/invoices/${invoiceId}/match`)).ok()).toBe(true);

  // Fiona entered it: no approve button, a note instead, and the API refuses.
  await fiona.goto(`/invoices/${invoiceId}`);
  await expect(fiona.getByRole("button", { name: "Approve invoice" })).toHaveCount(0);
  await expect(fiona.getByTestId("approve-blocked")).toContainText("another person has to approve");
  const refused = await apiPost(fiona, `/api/v1/invoices/${invoiceId}/approve`);
  expect(refused.status()).toBe(403);
  expect(await refused.text()).toContain("cannot approve it");

  // Ada did not enter it and approves it.
  const ada = await browser.newPage();
  await login(ada, "admin@hexprocure.dev");
  await ada.goto(`/invoices/${invoiceId}`);
  await ada.getByRole("button", { name: "Approve invoice" }).click();
  await expect(ada.getByTestId("status")).toHaveText("APPROVED");
  await ada.close();
});
