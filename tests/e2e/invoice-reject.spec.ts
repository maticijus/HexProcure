import { test, expect } from "@playwright/test";
import { login, apiPost, dbQuery } from "./helpers";

test("the person who entered an invoice cannot approve it, an ADMIN rejects it with a reason and the number is free again", async ({ page }) => {
  const number = `REJ-${Date.now()}`;
  await login(page, "fiona@hexprocure.dev");
  const supplierId = (await dbQuery<{ id: string }>("INSERT INTO suppliers(name) VALUES ($1) RETURNING id", [`Reject ${number} GmbH`])).rows[0].id;
  const options = await page.request.get("/api/v1/meta/options").then((r) => r.json());
  const costCenterId = options.costCenters.find((c: { name: string }) => c.name === "IT").id as string;
  const body = {
    supplierId,
    currency: "EUR",
    number,
    issueDate: new Date().toISOString().slice(0, 10),
    lines: [{ description: "Probe", costCenterId, quantity: 1, unitPriceMinor: 60_000 }],
  };
  const created = await apiPost(page, "/api/v1/invoices", body);
  expect(created.status()).toBe(201);
  const id = (await created.json()).id as string;

  // Fiona holds the FINANCE step, and entered the invoice: no approve button, a note instead.
  await page.goto(`/invoices/${id}`);
  await expect(page.getByRole("button", { name: "Approve invoice" })).toHaveCount(0);
  await expect(page.getByTestId("approve-blocked")).toContainText("another person has to approve");
  const refused = await apiPost(page, `/api/v1/invoices/${id}/approve`);
  expect(refused.status()).toBe(403);
  expect(await refused.text()).toContain("entered");

  // Ada rejects with a reason.
  await page.context().clearCookies();
  await login(page, "admin@hexprocure.dev");
  await page.goto(`/invoices/${id}`);
  await page.getByTestId("reject-open").click();
  await page.getByTestId("reject-reason").fill("wrong supplier");
  await page.getByTestId("reject-confirm").click();
  await expect(page.getByTestId("status")).toHaveText("REJECTED");
  await expect(page.getByTestId("close-reason")).toHaveText("wrong supplier");
  await expect(page.getByTestId("closed-by")).toHaveText("Ada Admin");
  await expect(page.getByRole("button", { name: "Reject" })).toHaveCount(0);
  const budget = await dbQuery("SELECT 1 FROM budget_reservations WHERE invoice_id = $1", [id]);
  expect(budget.rowCount).toBe(0);

  // The number is free: the same supplier and number can be entered again.
  const again = await apiPost(page, "/api/v1/invoices", body);
  expect(again.status()).toBe(201);
});
