import { test, expect } from "@playwright/test";
import { login, apiPost, dbQuery } from "./helpers";

const SAME = "E2E gaskets";

test("an order invoice with two lines of one description is resubmitted on the right order lines", async ({ browser }) => {
  test.setTimeout(120_000);
  const number = `ORS-${Date.now()}`;
  const [fiona, max, ada] = await Promise.all(
    ["fiona", "max", "admin"].map(async (name) => {
      const page = await browser.newPage();
      await login(page, `${name}@hexprocure.dev`);
      return page;
    }),
  );
  const options = await fiona.request.get("/api/v1/meta/options").then((r) => r.json());
  const supplierId = options.suppliers.find((s: { name: string }) => s.name === "Acme Office GmbH").id;
  const costCenterId = options.costCenters.find((c: { name: string }) => c.name === "IT").id;

  const requisition = await apiPost(max, "/api/v1/requisitions", {
    supplierId,
    costCenterId,
    currency: "EUR",
    lines: [
      { description: SAME, quantity: 2, unitPriceMinor: 10_000 },
      { description: SAME, quantity: 3, unitPriceMinor: 5_000 },
    ],
  });
  expect(requisition.status()).toBe(201);
  const requisitionId = (await requisition.json()).id as string;
  expect((await apiPost(max, `/api/v1/requisitions/${requisitionId}/submit`)).ok()).toBe(true);
  const approval = (await dbQuery<{ id: string }>("SELECT id FROM approvals WHERE requisition_id = $1", [requisitionId])).rows[0];
  expect((await apiPost(ada, `/api/v1/approvals/${approval.id}/decide`, { decision: "approve" })).ok()).toBe(true);
  const order = await apiPost(max, `/api/v1/requisitions/${requisitionId}/order`);
  expect(order.ok()).toBe(true);
  const purchaseOrderId = (await order.json()).purchaseOrderId as string;

  // Quantities differ, so a crossed mapping shows.
  const poLines = (await dbQuery<{ id: string }>("SELECT id FROM po_lines WHERE purchase_order_id = $1 ORDER BY quantity_ordered", [purchaseOrderId])).rows;
  const [two, three] = poLines.map((l) => l.id);
  const receipt = await apiPost(max, `/api/v1/purchase-orders/${purchaseOrderId}/receipts`, {
    lines: [{ poLineId: two, quantityReceived: 2 }, { poLineId: three, quantityReceived: 3 }],
  });
  expect(receipt.status()).toBe(201);

  const created = await apiPost(fiona, "/api/v1/invoices", {
    supplierId,
    purchaseOrderId,
    number,
    lines: [{ poLineId: two, quantity: 2, unitPriceMinor: 10_000 }, { poLineId: three, quantity: 3, unitPriceMinor: 5_000 }],
  });
  expect(created.status()).toBe(201);
  const id = (await created.json()).id as string;
  expect((await apiPost(fiona, `/api/v1/invoices/${id}/match`)).ok()).toBe(true);
  expect((await apiPost(ada, `/api/v1/invoices/${id}/reject`, { reason: "wrong number" })).ok()).toBe(true);

  await fiona.goto(`/invoices/${id}`);
  await fiona.getByTestId("resubmit-link").click();
  await fiona.waitForURL(/\/invoices\/new\?resubmit=/);
  const boxes = fiona.getByRole("group", { name: SAME });
  await expect(boxes).toHaveCount(2);
  const prefilled = await Promise.all(
    [0, 1].map(async (i) => `${await boxes.nth(i).getByLabel("Quantity").inputValue()} x ${await boxes.nth(i).getByLabel("Unit price").inputValue()}`),
  );
  expect(prefilled.sort()).toEqual(["2 x 100.00", "3 x 50.00"]);
  await fiona.getByLabel("Invoice number").fill(`${number}-B`);
  await fiona.getByRole("button", { name: "Save invoice" }).click();
  await fiona.waitForURL(`**/invoices/${id}`);
  // An order invoice comes back PENDING and is matched again.
  await expect(fiona.getByTestId("status")).toHaveText("PENDING");
  await fiona.getByRole("button", { name: "Match" }).click();
  await expect(fiona.getByTestId("status")).toHaveText("MATCHED");
  const saved = await dbQuery<{ po_line_id: string; quantity: string; unit_price_minor: string }>(
    "SELECT po_line_id, quantity, unit_price_minor FROM invoice_lines WHERE invoice_id = $1 ORDER BY quantity",
    [id],
  );
  expect(saved.rows.map((r) => [r.po_line_id, Number(r.quantity), Number(r.unit_price_minor)])).toEqual([
    [two, 2, 10_000],
    [three, 3, 5_000],
  ]);
  await Promise.all([fiona.close(), max.close(), ada.close()]);
});

test("the person who entered a document reads why they cannot approve it, per kind", async ({ page }) => {
  const number = `CNS-${Date.now()}`;
  await login(page, "fiona@hexprocure.dev");
  await page.goto("/invoices/new");
  await page.getByRole("button", { name: "Without purchase order" }).click();
  await page.getByLabel("Supplier").selectOption({ label: "Acme Office GmbH" });
  await page.getByLabel("Issue date").fill(new Date().toISOString().slice(0, 10));
  await page.getByLabel("Invoice number").fill(number);
  const line = page.getByRole("group", { name: "Line 1" });
  await line.getByLabel("Description").fill("Audit fee");
  await line.getByLabel("Unit price").fill("600.00");
  await line.getByLabel("Cost center").selectOption({ label: "IT" });
  await page.getByRole("button", { name: "Save invoice" }).click();
  await page.waitForURL(/\/invoices\/[0-9a-f-]{36}$/);
  const invoiceUrl = page.url();
  await expect(page.getByTestId("approve-blocked")).toHaveText("You entered this invoice, so another person has to approve it.");

  await page.context().clearCookies();
  await login(page, "admin@hexprocure.dev");
  await page.goto(invoiceUrl);
  await page.getByRole("button", { name: "Approve invoice" }).click();
  await expect(page.getByTestId("status")).toHaveText("APPROVED");
  await page.context().clearCookies();
  await login(page, "fiona@hexprocure.dev");
  await page.goto(invoiceUrl);
  await page.getByRole("link", { name: "Create credit note" }).click();
  await page.getByLabel("Credit note number").fill(`${number}-CN`);
  await page.getByLabel("Unit price").fill("150.00");
  await page.getByRole("button", { name: "Save credit note" }).click();
  await page.waitForURL(/\/invoices\/[0-9a-f-]{36}$/);
  await page.getByRole("button", { name: "Match" }).click();
  await expect(page.getByTestId("approve-blocked")).toHaveText("You entered this credit note, so another person has to approve it.");

  // Another person gets a button that names the kind.
  const noteUrl = page.url();
  await page.context().clearCookies();
  await login(page, "admin@hexprocure.dev");
  await page.goto(noteUrl);
  await expect(page.getByRole("button", { name: "Approve credit note" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve invoice" })).toHaveCount(0);
});
