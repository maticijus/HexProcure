import { test, expect } from "@playwright/test";
import { login, dbQuery } from "./helpers";

test("audit log: admin sees an agent-attributed row, others are refused", async ({ browser }) => {
  const label = `Buyer bot ${Date.now()}`;
  await dbQuery(
    `INSERT INTO audit_events (entity_type, entity_id, action, actor_user_id, payload)
     SELECT 'requisition', gen_random_uuid(), 'SUBMITTED', id, $1::jsonb FROM users WHERE email = 'rita@hexprocure.dev'`,
    [JSON.stringify({ token: { id: "00000000-0000-0000-0000-000000000001", kind: "agent", label } })],
  );

  const ada = await browser.newPage();
  await login(ada, "admin@hexprocure.dev");
  await ada.getByRole("link", { name: "Audit log" }).click();
  await expect(ada.getByRole("heading", { name: "Audit log" })).toBeVisible();
  await ada.getByLabel("Agent name").fill(label);
  await ada.getByRole("button", { name: "Filter" }).click();
  const row = ada.locator("tr", { hasText: `via agent ${label}` });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Submitted");
  await expect(row.locator("td[title='SUBMITTED']")).toHaveCount(1);
  await expect(row).toContainText("Requisition");
  await expect(ada.getByLabel("Action").locator("option", { hasText: "Submitted" })).toHaveCount(1);
  await expect(ada.getByLabel("Record type").locator("option", { hasText: "Requisition" })).toHaveCount(1);
  await expect(ada.getByText("00000000-0000-0000-0000-000000000001")).toHaveCount(0);

  const rita = await browser.newPage();
  await login(rita, "rita@hexprocure.dev");
  await rita.goto("/admin/audit-log");
  await expect(rita.getByRole("heading", { name: "Audit log" })).toBeVisible();
  await expect(rita.getByLabel("Agent name")).toHaveCount(0);
});
