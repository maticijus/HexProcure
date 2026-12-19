import { test, expect } from "@playwright/test";
import { login, apiPost, dbQuery } from "./helpers";

test("rita withdraws and edits, the old round leaves max's inbox, admin cancels", async ({ browser }) => {
  test.setTimeout(120_000);
  const rita = await browser.newPage();
  await login(rita, "rita@hexprocure.dev");
  const options = await rita.request.get("/api/v1/meta/options").then((r) => r.json());
  const supplierId = options.suppliers.find((s: { name: string }) => s.name === "Acme Office GmbH").id;
  const costCenterId = options.costCenters.find((c: { name: string }) => c.name === "IT").id;
  const created = await apiPost(rita, "/api/v1/requisitions", {
    supplierId, costCenterId, currency: "EUR", lines: [{ description: "Lifecycle chairs", quantity: 1, unitPriceMinor: 10_000 }],
  });
  expect(created.status()).toBe(201);
  const id = (await created.json()).id as string;
  expect((await apiPost(rita, `/api/v1/requisitions/${id}/submit`)).status()).toBe(200);

  await rita.goto(`/requisitions/${id}`);
  await expect(rita.getByTestId("status")).toContainText("SUBMITTED");
  await rita.getByRole("button", { name: "Withdraw" }).click();
  await expect(rita.getByTestId("status")).toContainText("DRAFT");
  await expect(rita.getByText("earlier round")).toBeVisible();

  const max = await browser.newPage();
  await login(max, "max@hexprocure.dev");
  await max.goto("/approvals");
  await expect(max.getByText("Lifecycle chairs")).toHaveCount(0);
  const live = await dbQuery<{ n: string }>("SELECT count(*) AS n FROM approvals WHERE requisition_id = $1 AND superseded_at IS NULL", [id]);
  expect(live.rows[0].n).toBe("0");

  await rita.getByRole("link", { name: "Edit" }).click();
  await rita.waitForURL(`**/requisitions/${id}/edit`);
  await rita.getByLabel("Quantity", { exact: true }).fill("3");
  await rita.getByRole("button", { name: "Save changes" }).click();
  await rita.waitForURL(`**/requisitions/${id}`);
  await expect(rita.getByText("€300.00").first()).toBeVisible();
  await rita.getByRole("button", { name: "Submit" }).click();
  await expect(rita.getByTestId("status")).toContainText("SUBMITTED");
  await expect(rita.getByRole("button", { name: "Cancel requisition" })).toHaveCount(0);

  const admin = await browser.newPage();
  await login(admin, "admin@hexprocure.dev");
  await admin.goto(`/requisitions/${id}`);
  admin.once("dialog", (d) => d.accept());
  await admin.getByRole("button", { name: "Cancel requisition" }).click();
  await expect(admin.getByTestId("status")).toContainText("CANCELLED");
  await expect(admin.getByRole("button", { name: "Cancel requisition" })).toHaveCount(0);
  await max.goto("/approvals");
  await expect(max.getByText("Lifecycle chairs")).toHaveCount(0);
  for (const p of [rita, max, admin]) await p.close();
});
