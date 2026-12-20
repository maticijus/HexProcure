import { test, expect } from "@playwright/test";
import { login, apiPost, dbQuery } from "./helpers";

test("fiona edits a rejected invoice, resubmits it, and ada approves it", async ({ page }) => {
  const number = `RSB-${Date.now()}`;
  await login(page, "fiona@hexprocure.dev");
  const supplierId = (await dbQuery<{ id: string }>("INSERT INTO suppliers(name) VALUES ($1) RETURNING id", [`Resubmit ${number} GmbH`])).rows[0].id;
  const options = await page.request.get("/api/v1/meta/options").then((r) => r.json());
  const costCenterId = options.costCenters.find((c: { name: string }) => c.name === "IT").id as string;
  const created = await apiPost(page, "/api/v1/invoices", {
    supplierId,
    currency: "EUR",
    number,
    issueDate: new Date().toISOString().slice(0, 10),
    lines: [{ description: "Probe", costCenterId, quantity: 1, unitPriceMinor: 60_000 }],
  });
  expect(created.status()).toBe(201);
  const id = (await created.json()).id as string;

  // Ada rejects it; she did not enter it and has no resubmit link.
  await page.context().clearCookies();
  await login(page, "admin@hexprocure.dev");
  await page.goto(`/invoices/${id}`);
  await page.getByTestId("reject-open").click();
  await page.getByTestId("reject-reason").fill("wrong price");
  await page.getByTestId("reject-confirm").click();
  await expect(page.getByTestId("status")).toHaveText("REJECTED");
  await expect(page.getByTestId("resubmit-link")).toHaveCount(0);

  // Fiona entered it: she sees the reject note and the link, edits the price and the number, and resubmits.
  await page.context().clearCookies();
  await login(page, "fiona@hexprocure.dev");
  await page.goto(`/invoices/${id}`);
  await expect(page.getByTestId("close-reason")).toHaveText("wrong price");
  await page.getByTestId("resubmit-link").click();
  await page.waitForURL(/\/invoices\/new\?resubmit=/);
  await expect(page.getByLabel("Invoice number")).toHaveValue(number);
  await expect(page.getByLabel("Unit price")).toHaveValue("600.00");
  await page.getByLabel("Invoice number").fill(`${number}-B`);
  await page.getByLabel("Unit price").fill("550.00");
  await page.getByRole("button", { name: "Save invoice" }).click();
  await page.waitForURL(`**/invoices/${id}`);
  await expect(page.getByTestId("status")).toHaveText("MATCHED");
  await expect(page.getByTestId("net-total")).toContainText("550");
  await expect(page.getByTestId("resubmit-link")).toHaveCount(0);
  await expect(page.getByTestId("entered-by")).toHaveText("Fiona Finance");
  // She still cannot approve what she entered.
  await expect(page.getByRole("button", { name: "Approve invoice" })).toHaveCount(0);

  // Ada approves the new round.
  await page.context().clearCookies();
  await login(page, "admin@hexprocure.dev");
  await page.goto(`/invoices/${id}`);
  await page.getByRole("button", { name: "Approve invoice" }).click();
  await expect(page.getByTestId("status")).toHaveText("APPROVED");
  await expect(page.getByTestId("approved-by")).toHaveText("Ada Admin");
});
