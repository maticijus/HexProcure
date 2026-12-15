import { test, expect } from "@playwright/test";
import { login } from "./helpers";

test("agent token limits are typed in major units and listed formatted", async ({ page }) => {
  await login(page, "admin@hexprocure.dev");
  await page.goto("/admin/agent-tokens");
  await page.waitForLoadState("networkidle");

  await page.getByLabel("Token name").fill("E2E buyer");
  await page.getByLabel("Agent name shown in the audit trail").fill("E2E Buyer Bot");
  await page.getByLabel("requisitions:write").check();
  await page.getByLabel("purchase-orders:write").check();
  await page.getByLabel("Per order").fill("500.00");
  await page.getByLabel("Per 24 hours, all orders together").fill("1000.00");
  await page.getByRole("button", { name: "Create token" }).click();

  await expect(page.getByText("Copy this token now")).toBeVisible();
  const row = page.getByRole("row", { name: /E2E Buyer Bot/ });
  await expect(row).toContainText("500.00");
  await expect(row).toContainText("1,000.00");
  await expect(row).not.toContainText("5.00 ");
});

test("agent token form rejects an amount with too many decimals", async ({ page }) => {
  await login(page, "admin@hexprocure.dev");
  await page.goto("/admin/agent-tokens");
  await page.waitForLoadState("networkidle");
  await page.getByLabel("Token name").fill("bad");
  await page.getByLabel("Agent name shown in the audit trail").fill("Bad Bot");
  await page.getByLabel("requisitions:write").check();
  await page.getByLabel("Per order").fill("5.005");
  await page.getByLabel("Per 24 hours, all orders together").fill("10");
  await page.getByRole("button", { name: "Create token" }).click();
  await expect(page.getByText(/decimals/)).toBeVisible();
});
