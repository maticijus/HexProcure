import { test, expect } from "@playwright/test";
import { login, dbQuery } from "./helpers";

test("approval inbox: manager sees who submitted an agent order and what it buys", async ({ page }) => {
  const label = `Inbox bot ${Date.now()}`;
  const description = `Aardvark desk ${Date.now()}`;
  const { rows } = await dbQuery<{ id: string }>(
    `WITH r AS (
       INSERT INTO requisitions (requester_id, supplier_id, cost_center_id, status)
       SELECT (SELECT id FROM users WHERE email = 'rita@hexprocure.dev'), (SELECT id FROM suppliers LIMIT 1), (SELECT id FROM cost_centers LIMIT 1), 'SUBMITTED'
       RETURNING id
     ), l AS (
       INSERT INTO requisition_lines (requisition_id, description, quantity, unit_price_minor)
       SELECT id, $1, 1, 10000 FROM r UNION ALL SELECT id, 'Desk lamp', 1, 2000 FROM r
     ), a AS (
       INSERT INTO approvals (requisition_id, approver_role, sequence) SELECT id, 'MANAGER', 1 FROM r
     ), e AS (
       INSERT INTO audit_events (entity_type, entity_id, action, actor_user_id, payload)
       SELECT 'requisition', r.id, 'SUBMITTED', (SELECT id FROM users WHERE email = 'rita@hexprocure.dev'), $2::jsonb FROM r
     ) SELECT id FROM r`,
    [description, JSON.stringify({ token: { id: "00000000-0000-0000-0000-000000000002", kind: "agent", label } })],
  );

  await login(page, "max@hexprocure.dev");
  await page.goto("/approvals");
  const row = page.locator("tr", { hasText: description });
  await expect(row).toContainText(`Submitted by agent ${label}`);
  await expect(row).toContainText("and 1 more");

  await page.goto(`/requisitions/${rows[0].id}`);
  await expect(page.getByText(`Submitted by agent ${label}`)).toBeVisible();
});

test("requisition detail: an agent-created draft says created, not submitted", async ({ page }) => {
  const label = `Draft bot ${Date.now()}`;
  const { rows } = await dbQuery<{ id: string }>(
    `WITH r AS (
       INSERT INTO requisitions (requester_id, supplier_id, cost_center_id, status)
       SELECT (SELECT id FROM users WHERE email = 'rita@hexprocure.dev'), (SELECT id FROM suppliers LIMIT 1), (SELECT id FROM cost_centers LIMIT 1), 'DRAFT'
       RETURNING id
     ), e AS (
       INSERT INTO audit_events (entity_type, entity_id, action, actor_user_id, payload)
       SELECT 'requisition', r.id, 'CREATED', (SELECT id FROM users WHERE email = 'rita@hexprocure.dev'), $1::jsonb FROM r
     ) SELECT id FROM r`,
    [JSON.stringify({ token: { id: "00000000-0000-0000-0000-000000000003", kind: "agent", label } })],
  );
  await login(page, "max@hexprocure.dev");
  await page.goto(`/requisitions/${rows[0].id}`);
  await expect(page.getByText(`Created by agent ${label}`)).toBeVisible();
  await expect(page.getByText(`Submitted by agent ${label}`)).toHaveCount(0);
});
