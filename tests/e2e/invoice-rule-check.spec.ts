import { test, expect } from "@playwright/test";
import { login, apiPost, dbQuery } from "./helpers";

const ORIGIN = new URL(process.env.E2E_BASE_URL ?? `http://localhost:${process.env.E2E_PORT ?? 3100}`).origin;

test("a BLOCK rule on the due date stops the approval until the due date is filled", async ({ page }) => {
  const number = `RC-${Date.now()}`;

  // ADMIN applies the UK template and raises the due date rule to BLOCK.
  await login(page, "admin@hexprocure.dev");
  const applied = await apiPost(page, "/api/v1/invoice-rules/active", { templateKey: "uk", replace: true });
  expect(applied.status()).toBe(201);
  const { version } = await applied.json();
  const raised = await page.request.patch("/api/v1/invoice-rules/active/rules/uk.due_date", {
    headers: { origin: ORIGIN },
    data: { version, level: "BLOCK" },
  });
  expect(raised.status()).toBe(200);

  try {
    // FINANCE enters an invoice without a due date.
    await page.context().clearCookies();
    await login(page, "fiona@hexprocure.dev");
    const supplierId = (await dbQuery<{ id: string }>("INSERT INTO suppliers(name) VALUES ($1) RETURNING id", [`Rule ${number} GmbH`])).rows[0].id;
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
    const made = await created.json();
    expect(made.ruleCheck.blocked).toBe(true);
    const id = made.id as string;

    await page.goto(`/invoices/${id}`);
    await expect(page.getByTestId("rule-check")).toContainText("due date");

    // A second user is refused with the named error.
    await page.context().clearCookies();
    await login(page, "admin@hexprocure.dev");
    const refused = await apiPost(page, `/api/v1/invoices/${id}/approve`);
    expect(refused.status()).toBe(409);
    expect(await refused.text()).toContain("INVOICE_RULE_BLOCK");

    // The due date is filled; the same second user approves.
    await page.context().clearCookies();
    await login(page, "fiona@hexprocure.dev");
    const fixed = await page.request.patch(`/api/v1/invoices/${id}`, { headers: { origin: ORIGIN }, data: { dueDate: "2099-01-31" } });
    expect(fixed.status()).toBe(200);
    await page.context().clearCookies();
    await login(page, "admin@hexprocure.dev");
    await page.goto(`/invoices/${id}`);
    await expect(page.getByTestId("rule-check")).not.toContainText("Approval is blocked");
    await page.getByRole("button", { name: "Approve invoice" }).click();
    await expect(page.getByTestId("status")).toHaveText("APPROVED");
  } finally {
    await dbQuery("UPDATE invoice_rule_sets SET is_active = NULL, deactivated_at = now(), deactivated_by_user_id = (SELECT id FROM users WHERE email = 'admin@hexprocure.dev') WHERE is_active = true");
  }
});
