import { test, expect } from "@playwright/test";
import { login, PASSWORD } from "./helpers";

test("admin creates a manager, the manager signs in, admin deactivates, the manager's next request is rejected", async ({ page, browser }) => {
  const email = `e2e-manager-${Date.now()}@hexprocure.dev`;

  await login(page, "admin@hexprocure.dev");
  await page.goto("/admin/users");
  await page.waitForLoadState("networkidle");
  await page.getByLabel("Name", { exact: true }).fill("E2E Manager");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.locator("form select").selectOption("MANAGER");
  await page.getByLabel("Initial password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create user" }).click();
  const row = page.getByRole("row", { name: new RegExp(email) });
  await expect(row).toBeVisible();

  const managerContext = await browser.newContext();
  const managerPage = await managerContext.newPage();
  await login(managerPage, email);
  expect((await managerPage.request.get("/api/v1/requisitions")).status()).toBe(200);

  await row.getByRole("button", { name: "Deactivate" }).click();
  await expect(row).toContainText("Deactivated");

  expect((await managerPage.request.get("/api/v1/requisitions")).status()).toBe(403);
  await managerPage.goto("/dashboard");
  await expect(managerPage).toHaveURL(/\/login/);
  await managerContext.close();
});

test("a user without a password shows as invitation pending, and an invitation without mail setup says so", async ({ page }) => {
  const email = `e2e-invited-${Date.now()}@hexprocure.dev`;
  await login(page, "admin@hexprocure.dev");
  await page.goto("/admin/users");
  await page.waitForLoadState("networkidle");
  await page.getByLabel("Name", { exact: true }).fill("E2E Invited");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Send invitation").check();
  await page.getByRole("button", { name: "Create user" }).click();
  await expect(page.getByText("the invitation was not sent: Mail is not configured")).toBeVisible();

  const row = page.getByRole("row", { name: new RegExp(email) });
  await expect(row).toContainText("Invitation pending");
  await row.getByRole("button", { name: "Resend invitation" }).click();
  await expect(row.getByText("Mail is not configured")).toBeVisible();
});
