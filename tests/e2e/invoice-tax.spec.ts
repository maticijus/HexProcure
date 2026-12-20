import { test, expect } from "@playwright/test";
import { login, apiPost, dbQuery } from "./helpers";

const NUMBER = `TAX-${Date.now()}`;

test("fiona enters two tax rates and reads net, tax and gross on the invoice", async ({ browser }) => {
  test.setTimeout(120_000);

  const max = await browser.newPage();
  await login(max, "max@hexprocure.dev");
  const options = await max.request.get("/api/v1/meta/options").then((r) => r.json());
  const supplierId = options.suppliers.find((s: { name: string }) => s.name === "Acme Office GmbH").id;
  const costCenterId = options.costCenters.find((c: { name: string }) => c.name === "IT").id;
  const create = await apiPost(max, "/api/v1/requisitions", {
    supplierId,
    costCenterId,
    currency: "EUR",
    lines: [
      { description: "Tax goods A", quantity: 2, unitPriceMinor: 10_000 },
      { description: "Tax goods B", quantity: 1, unitPriceMinor: 5_000 },
    ],
  });
  expect(create.ok()).toBe(true);
  const requisitionId = (await create.json()).id as string;
  expect((await apiPost(max, `/api/v1/requisitions/${requisitionId}/submit`)).ok()).toBe(true);
  const approval = (await dbQuery<{ id: string }>("SELECT id FROM approvals WHERE requisition_id = $1", [requisitionId])).rows[0];
  const admin = await browser.newPage();
  await login(admin, "admin@hexprocure.dev");
  expect((await apiPost(admin, `/api/v1/approvals/${approval.id}/decide`, { decision: "approve" })).ok()).toBe(true);
  await admin.close();
  const order = await apiPost(max, `/api/v1/requisitions/${requisitionId}/order`);
  expect(order.ok()).toBe(true);
  const poId = (await order.json()).purchaseOrderId as string;
  await max.close();

  const fiona = await browser.newPage();
  await login(fiona, "fiona@hexprocure.dev");
  await fiona.goto("/invoices/new");
  await expect(fiona.getByLabel("Stated tax total")).toBeVisible();
  await fiona.getByLabel("Purchase order").selectOption(poId);
  await fiona.getByLabel("Invoice number").fill(NUMBER);
  await fiona.getByLabel("Stated tax total").fill("41.50");
  await fiona.getByRole("group", { name: "Tax goods A" }).getByLabel("Tax rate (%)").fill("19");
  await fiona.getByRole("group", { name: "Tax goods B" }).getByLabel("Tax rate (%)").fill("7");
  await fiona.getByRole("button", { name: "Save invoice" }).click();
  await fiona.waitForURL(/\/invoices\/[0-9a-f-]{36}$/);

  await expect(fiona.getByTestId("net-total")).toHaveText("€250.00");
  await expect(fiona.getByTestId("tax-total")).toHaveText("€41.50");
  await expect(fiona.getByTestId("gross-total")).toHaveText("€291.50");
  await expect(fiona.getByTestId("stated-tax")).toHaveText("€41.50");
  await expect(fiona.getByTestId("tax-difference")).toHaveText("€0.00");
  const rowA = fiona.locator("tr", { hasText: "Tax goods A" });
  await expect(rowA).toContainText("19%");
  await expect(rowA).toContainText("€38.00");
  const rowB = fiona.locator("tr", { hasText: "Tax goods B" });
  await expect(rowB).toContainText("7%");
  await expect(rowB).toContainText("€3.50");
  await fiona.close();
});
