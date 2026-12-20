import { test, expect } from "@playwright/test";
import { login, apiPost, dbQuery } from "./helpers";

test("max sees no approve button on his own request", async ({ browser }) => {
  const max = await browser.newPage();
  await login(max, "max@hexprocure.dev");
  const options = await max.request.get("/api/v1/meta/options").then((r) => r.json());
  const supplierId = options.suppliers.find((s: { name: string }) => s.name === "Acme Office GmbH").id as string;
  const costCenterId = options.costCenters.find((c: { name: string }) => c.name === "IT").id as string;
  const created = await apiPost(max, "/api/v1/requisitions", {
    supplierId, costCenterId, currency: "EUR",
    lines: [{ description: "Person rule stools", quantity: 1, unitPriceMinor: 12_345 }],
  });
  expect(created.status()).toBe(201);
  const id = (await created.json()).id as string;
  expect((await apiPost(max, `/api/v1/requisitions/${id}/submit`)).status()).toBe(200);

  await max.goto("/approvals");
  const row = max.locator("tr", { hasText: "Person rule stools" });
  await expect(row).toBeVisible();
  await expect(row.getByRole("button", { name: "Approve" })).toHaveCount(0);
  await expect(row.getByTestId("own-request-note")).toBeVisible();
  await expect(row.getByRole("button", { name: "Reject" })).toBeVisible();

  await max.goto(`/requisitions/${id}`);
  await expect(max.getByRole("button", { name: "Approve" })).toHaveCount(0);
  await expect(max.getByTestId("own-request-note")).toBeVisible();

  const admin = await browser.newPage();
  await login(admin, "admin@hexprocure.dev");
  await admin.goto("/approvals");
  await expect(admin.locator("tr", { hasText: "Person rule stools" }).getByRole("button", { name: "Approve" })).toBeVisible();
  // leave the shared inbox empty for the specs that read "Nothing pending"
  const approval = (await dbQuery<{ id: string }>("SELECT id FROM approvals WHERE requisition_id = $1", [id])).rows[0];
  expect((await apiPost(admin, `/api/v1/approvals/${approval.id}/decide`, { decision: "reject" })).ok()).toBeTruthy();
  await max.close();
  await admin.close();
});
