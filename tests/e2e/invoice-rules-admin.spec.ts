import { test, expect, type Page } from "@playwright/test";
import { login } from "./helpers";

const RULE = "uk.issue_date";

async function turnOffAny(page: Page) {
  // The database is shared with other specs: start from no active set.
  await page.request.delete("/api/v1/invoice-rules/active", { headers: { origin: new URL(page.url()).origin } });
}

test("admin applies the UK template, edits a rule, sees the template value, resets, turns the set off", async ({ page }) => {
  page.on("dialog", (d) => d.accept());
  await login(page, "admin@hexprocure.dev");
  await turnOffAny(page);

  await page.goto("/admin/invoice-rules");
  await expect(page.getByTestId("rules-disclaimer")).toContainText("not tax or legal advice");
  await page.getByTestId("template-uk").getByRole("button", { name: "Apply this template" }).click();

  const row = page.getByTestId(`rule-${RULE}`);
  await expect(row).toBeVisible();
  await expect(row).not.toContainText("Changed");

  await row.getByLabel("Level").selectOption("BLOCK");
  await row.getByLabel("Label").fill("My issue date label");
  await row.getByRole("button", { name: "Save" }).click();

  await expect(row).toContainText("Changed");
  await expect(row).toContainText("Template:");
  await expect(row.getByLabel("Label")).toHaveValue("My issue date label");
  await expect(row.getByLabel("Level")).toHaveValue("BLOCK");

  // A rule that needs a field the app does not hold: the options above its highest level are disabled.
  const inert = page.getByTestId("rule-uk.time_of_supply");
  await expect(inert.getByLabel("Level").locator('option[value="WARN"]')).toHaveJSProperty("disabled", true);
  await expect(inert.getByLabel("Level").locator('option[value="BLOCK"]')).toHaveJSProperty("disabled", true);
  // A field that cannot be corrected after the invoice is saved: WARN at most.
  const warnOnly = page.getByTestId("rule-uk.unit_price");
  await expect(warnOnly.getByLabel("Level").locator('option[value="BLOCK"]')).toHaveJSProperty("disabled", true);
  await expect(warnOnly.getByLabel("Level").locator('option[value="WARN"]')).toHaveJSProperty("disabled", false);

  await row.getByRole("button", { name: "Reset" }).click();
  await expect(row).not.toContainText("Changed");
  await expect(row.getByLabel("Level")).toHaveValue("WARN");

  await page.getByRole("button", { name: "Turn off" }).click();
  await expect(page.getByTestId("template-uk")).toBeVisible();
  await expect(page.getByTestId(`rule-${RULE}`)).toHaveCount(0);
});

test("a label with markup is shown as text", async ({ page }) => {
  page.on("dialog", (d) => d.accept());
  await login(page, "admin@hexprocure.dev");
  await turnOffAny(page);
  await page.goto("/admin/invoice-rules");
  await page.getByTestId("template-uk").getByRole("button", { name: "Apply this template" }).click();
  const row = page.getByTestId(`rule-${RULE}`);
  await row.getByLabel("Label").fill("<img src=x onerror=alert(1)>");
  await row.getByRole("button", { name: "Save" }).click();
  await expect(row).toContainText("Changed");
  await page.reload();
  expect(await page.locator("img[src='x']").count()).toBe(0);
  await expect(page.getByTestId(`rule-${RULE}`).getByLabel("Label")).toHaveValue("<img src=x onerror=alert(1)>");
  await page.getByRole("button", { name: "Turn off" }).click();
  await expect(page.getByTestId("template-uk")).toBeVisible();
});

test("finance sees the rules without a control, a requester gets no access", async ({ browser, page }) => {
  page.on("dialog", (d) => d.accept());
  await login(page, "admin@hexprocure.dev");
  await turnOffAny(page);
  await page.goto("/admin/invoice-rules");
  await page.getByTestId("template-uk").getByRole("button", { name: "Apply this template" }).click();
  await expect(page.getByTestId(`rule-${RULE}`)).toBeVisible();

  const finance = await browser.newContext();
  const fPage = await finance.newPage();
  await login(fPage, "fiona@hexprocure.dev");
  await fPage.goto("/admin/invoice-rules");
  await expect(fPage.getByTestId("rules-disclaimer")).toBeVisible();
  await expect(fPage.getByTestId(`rule-${RULE}`)).toBeVisible();
  await expect(fPage.locator("select, input, button:has-text('Save'), button:has-text('Turn off')")).toHaveCount(0);
  await finance.close();

  const requester = await browser.newContext();
  const rPage = await requester.newPage();
  await login(rPage, "rita@hexprocure.dev");
  await rPage.goto("/admin/invoice-rules");
  await expect(rPage.getByText("This page is available to")).toBeVisible();
  await expect(rPage.getByTestId(`rule-${RULE}`)).toHaveCount(0);
  await requester.close();

  await page.reload();
  await page.getByRole("button", { name: "Turn off" }).click();
  await expect(page.getByTestId("template-uk")).toBeVisible();
});

test("a stale edit shows the message and the fresh state", async ({ page }) => {
  page.on("dialog", (d) => d.accept());
  await login(page, "admin@hexprocure.dev");
  await turnOffAny(page);
  await page.goto("/admin/invoice-rules");
  await page.getByTestId("template-uk").getByRole("button", { name: "Apply this template" }).click();
  const row = page.getByTestId(`rule-${RULE}`);
  await expect(row).toBeVisible();

  // Another admin changes the set meanwhile: the version the page holds is now old.
  const origin = new URL(page.url()).origin;
  const active = await (await page.request.get("/api/v1/invoice-rules/active")).json();
  const version = (active.data ?? active).version;
  const res = await page.request.patch(`/api/v1/invoice-rules/active/rules/${RULE}`, {
    headers: { origin },
    data: { version, label: "Changed elsewhere" },
  });
  expect(res.status()).toBe(200);

  await row.getByLabel("Level").selectOption("BLOCK");
  await row.getByRole("button", { name: "Save" }).click();
  await expect(row).toContainText("The rule set changed meanwhile");
  await expect(row.getByLabel("Label")).toHaveValue("Changed elsewhere");
  await expect(row.getByLabel("Level")).toHaveValue("WARN");

  await page.getByRole("button", { name: "Turn off" }).click();
  await expect(page.getByTestId("template-uk")).toBeVisible();
});
