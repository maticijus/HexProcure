import { randomUUID } from "node:crypto";
import { test, expect, request, type APIRequestContext, type Page } from "@playwright/test";
import { PASSWORD, apiPost, dbQuery, login } from "./helpers";

// The agent tokens and refusal rows stay in the e2e database for the wave gate. When this spec runs
// alone, the newest token is the one of Max, which has rows of all three kinds.
test.describe.configure({ mode: "serial" });

const one = async (sql: string, values: unknown[] = []) => (await dbQuery<{ id: string }>(sql, values)).rows[0].id;
const tokenIdOf = (label: string) => one("SELECT id FROM api_tokens WHERE agent_label = $1 ORDER BY created_at DESC LIMIT 1", [label]);

const rows = (page: Page, kind: "done" | "sent-to-person" | "refused") => page.locator(`[data-testid="activity-row"][data-kind="${kind}"]`);

const bearer = (baseURL: string, token: string) => request.newContext({ baseURL, extraHTTPHeaders: { authorization: `Bearer ${token}` } });

const orderBody = async () => ({
  supplierId: await one("SELECT id FROM suppliers ORDER BY name LIMIT 1"),
  costCenterId: await one("SELECT id FROM cost_centers ORDER BY name LIMIT 1"),
  currency: "EUR",
  lines: [{ description: "Activity spec line", quantity: 1, unitPriceMinor: 2_000 }],
});

/** One requisition, then two calls outside the scopes of the token. */
async function createAndGetRefused(agent: APIRequestContext) {
  const created = await agent.post("/api/v1/requisitions", { data: await orderBody() });
  expect(created.status()).toBe(201);
  for (let i = 0; i < 2; i++) expect((await agent.get("/api/v1/analytics/spend")).status()).toBe(403);
  return (await created.json()).id as string;
}

let adminTokenId = "";
let maxTokenId = "";

test("an admin mints a token and sees what it did and what was refused", async ({ page, baseURL }) => {
  await login(page, "admin@hexprocure.dev");
  await page.goto("/admin/agent-tokens");
  await page.waitForLoadState("networkidle");
  await page.getByLabel("Token name").fill("Activity spec");
  await page.getByLabel("Agent name shown in the audit trail").fill("Activity <b>Bot</b>");
  await page.getByLabel("requisitions:write").check();
  await page.getByRole("button", { name: "Create token" }).click();
  await expect(page.getByText("Copy this token now")).toBeVisible();

  const agent = await bearer(baseURL!, await page.locator("code").innerText());
  await createAndGetRefused(agent);
  await agent.dispose();

  await page.reload();
  await page.getByRole("link", { name: "Activity <b>Bot</b>" }).first().click();
  await expect(page.getByTestId("agent-activity")).toBeVisible();
  adminTokenId = page.url().split("/").pop()!;
  expect(adminTokenId).toBe(await tokenIdOf("Activity <b>Bot</b>"));

  await expect(rows(page, "done")).toHaveCount(1);
  await expect(rows(page, "done")).toHaveAttribute("data-action", "CREATED");
  await expect(rows(page, "refused")).toHaveCount(1);
  await expect(rows(page, "refused")).toHaveAttribute("data-action", "SCOPE");
  await expect(rows(page, "refused")).toContainText("GET /analytics/spend");
  await expect(rows(page, "refused")).toContainText("2 times since");
});

test("an owner who is not an admin sees the token, a submit sent to a person, and the refusals", async ({ page, baseURL }) => {
  await login(page, "admin@hexprocure.dev");
  const minted = await apiPost(page, "/api/v1/auth/tokens", {
    name: "Max buyer",
    kind: "agent",
    agentLabel: "Max Buyer Bot",
    ownerUserId: await one("SELECT id FROM users WHERE email = 'max@hexprocure.dev'"),
    scopes: ["requisitions:write", "purchase-orders:write"],
    autoApprove: { limitMinor: 500, dailyLimitMinor: 1_000, currency: "EUR" },
  });
  expect(minted.status()).toBe(201);
  const agent = await bearer(baseURL!, (await minted.json()).plaintext);
  const requisitionId = await createAndGetRefused(agent);
  expect((await agent.post(`/api/v1/requisitions/${requisitionId}/submit`)).status()).toBe(200);
  await agent.dispose();
  maxTokenId = await tokenIdOf("Max Buyer Bot");

  await page.context().clearCookies();
  await login(page, "max@hexprocure.dev");
  await page.getByRole("link", { name: "Agent tokens" }).click();
  await page.waitForURL("**/admin/agent-tokens");
  await expect(page.getByRole("button", { name: "Create token" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Activity <b>Bot</b>" })).toHaveCount(0);
  await page.getByRole("link", { name: "Max Buyer Bot" }).first().click();

  const sent = rows(page, "sent-to-person");
  await expect(sent).toHaveAttribute("data-action", "SUBMITTED");
  await expect(sent.getByTestId("sent-to-person-reason")).toHaveText("Sent to a person: the total is over the limit per order");
  await expect(sent.locator('[data-key="total"]')).toHaveText("Total: €20.00");
  await expect(sent.locator('[data-key="autoApproval"]')).toContainText("Limit: €5.00");
  await expect(sent.locator('[data-key="autoApproval"]')).not.toContainText("Reason:");
  await expect(rows(page, "done")).toHaveCount(1);
  await expect(rows(page, "refused")).toContainText("2 times since");
  await expect(page.locator('[data-fact="spent"]')).toHaveText("€0.00");

  // the reason is in view on a phone, without sideways scrolling
  await page.setViewportSize({ width: 390, height: 844 });
  const box = (await sent.getByTestId("sent-to-person-reason").boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.setViewportSize({ width: 1280, height: 720 });

  // a cursor or limit that cannot be read is the not-found state, not an error page
  for (const query of ["cursor=nonsense", "limit=0"]) {
    await page.goto(`/admin/agent-tokens/${maxTokenId}?${query}`);
    await expect(page.getByText("This page could not be found")).toBeVisible();
  }
  await page.goto(`/admin/agent-tokens/${maxTokenId}?limit=1`);
  await expect(rows(page, "done").or(rows(page, "sent-to-person"))).toHaveCount(1);
  await expect(rows(page, "sent-to-person")).toHaveCount(1);
  await expect(page.getByRole("link", { name: "Newest events" })).toHaveCount(0);
  await page.getByRole("link", { name: "Older events" }).click();
  await expect(page).toHaveURL(/cursor=/);
  await expect(page).toHaveURL(/limit=1/);
  await expect(rows(page, "done")).toHaveAttribute("data-action", "CREATED");
  await expect(rows(page, "sent-to-person")).toHaveCount(0);
  await page.getByRole("link", { name: "Newest events" }).click();
  await expect(rows(page, "sent-to-person")).toHaveCount(1);
  await expect(page).not.toHaveURL(/cursor=/);
  await page.getByRole("link", { name: "All agent tokens" }).click();
  await page.waitForURL("**/admin/agent-tokens");

  // the later specs expect an empty approval inbox: Ada rejects what the agent sent to a person
  await page.context().clearCookies();
  await login(page, "admin@hexprocure.dev");
  const approval = await one("SELECT id FROM approvals WHERE requisition_id = $1 AND decision IS NULL", [requisitionId]);
  expect((await apiPost(page, `/api/v1/approvals/${approval}/decide`, { decision: "reject" })).ok()).toBe(true);

  // an ADMIN reads the token of another person
  await page.goto(`/admin/agent-tokens/${maxTokenId}`);
  await expect(page.getByTestId("agent-activity")).toContainText("Max Manager");
  await expect(rows(page, "sent-to-person")).toHaveCount(1);
});

test("every other person gets the same not-found state, and a signed-out visitor the login page", async ({ browser }) => {
  const ownUserToken = async (email: string) =>
    one(
      "INSERT INTO api_tokens (user_id, name, token_hash, kind) SELECT id, 'plain', $2, 'user' FROM users WHERE email = $1 RETURNING id",
      [email, randomUUID()],
    );

  for (const name of ["rita", "max", "fiona"]) {
    const page = await browser.newPage();
    await login(page, `${name}@hexprocure.dev`);
    const foreign = [adminTokenId, await ownUserToken(`${name}@hexprocure.dev`), randomUUID(), "not-an-id"];
    if (name !== "max") foreign.push(maxTokenId);
    for (const id of foreign) {
      await page.goto(`/admin/agent-tokens/${id}`);
      await expect(page.getByText("This page could not be found"), `${name} ${id}`).toBeVisible();
      const html = await page.content();
      // the menu shows the reader's own name, so the owner name of Max's token is checked for the others
      const ownerNames = name === "max" ? ["Ada Admin"] : ["Ada Admin", "Max Manager"];
      for (const secret of ['data-testid="activity-row"', "Max Buyer Bot", "Activity &lt;b&gt;Bot", "Activity <b>Bot", ...ownerNames]) {
        expect(html, `${name} ${id}`).not.toContain(secret);
      }
    }
    if (name !== "max") {
      await page.goto("/admin/agent-tokens");
      await expect(page.getByText("This page is available to Admin users.")).toBeVisible();
      await expect(page.getByRole("link", { name: "Agent tokens" })).toHaveCount(0);
    }
    await page.close();
  }

  const signedOut = await browser.newPage();
  await signedOut.goto(`/admin/agent-tokens/${maxTokenId}`);
  await expect(signedOut).toHaveURL(/\/login$/);
  await signedOut.close();
});

test("an owner reads their token in the roles REQUESTER and FINANCE too", async ({ page, browser }) => {
  await login(page, "admin@hexprocure.dev");
  for (const name of ["rita", "fiona"]) {
    const minted = await apiPost(page, "/api/v1/auth/tokens", {
      name: `${name} reader`,
      kind: "agent",
      agentLabel: `${name} Reader Bot`,
      ownerUserId: await one("SELECT id FROM users WHERE email = $1", [`${name}@hexprocure.dev`]),
      scopes: ["requisitions:read"],
    });
    expect(minted.status()).toBe(201);
    // older than the token of Max, which the wave gate takes as the newest one
    await dbQuery("UPDATE api_tokens SET created_at = created_at - interval '1 day' WHERE agent_label = $1", [`${name} Reader Bot`]);
    const owner = await browser.newPage();
    await owner.context().request.post("/api/v1/auth/login", {
      headers: { origin: new URL(page.url()).origin },
      data: { email: `${name}@hexprocure.dev`, password: PASSWORD },
    });
    await owner.goto(`/admin/agent-tokens/${await tokenIdOf(`${name} Reader Bot`)}`);
    await expect(owner.getByTestId("agent-activity")).toContainText(`${name} Reader Bot`);
    await owner.close();
  }
});

test("the list and the page agree on the state, a long label wraps, and the spend has a cancelled part", async ({ page }) => {
  await login(page, "admin@hexprocure.dev");
  // limits need an owner who may order, so not the REQUESTER
  const long = "L".repeat(80);
  const owner = await one("SELECT id FROM users WHERE email = 'fiona@hexprocure.dev'");
  for (const agentLabel of ["fiona Old Bot", "fiona Cut Bot", long]) {
    const minted = await apiPost(page, "/api/v1/auth/tokens", {
      name: agentLabel,
      kind: "agent",
      agentLabel,
      ownerUserId: owner,
      scopes: ["requisitions:read"],
      autoApprove: { limitMinor: 500, dailyLimitMinor: 1_000, currency: "EUR" },
    });
    expect(minted.status()).toBe(201);
    // older than the token of Max, which the wave gate takes as the newest one
    await dbQuery("UPDATE api_tokens SET created_at = created_at - interval '1 day' WHERE agent_label = $1", [agentLabel]);
  }
  await dbQuery("UPDATE api_tokens SET expires_at = now() - interval '1 minute' WHERE agent_label = 'fiona Old Bot'");
  await dbQuery("UPDATE api_tokens SET revoked_at = now() WHERE agent_label = 'fiona Cut Bot'");
  const oldId = await tokenIdOf("fiona Old Bot");
  for (const [status, total] of [["REJECTED", 300], ["CANCELLED", 200]]) {
    await dbQuery(
      `INSERT INTO requisitions (requester_id, supplier_id, cost_center_id, status, auto_approved_token_id, auto_approved_total_minor, auto_approved_at)
       SELECT $1, (SELECT id FROM suppliers LIMIT 1), (SELECT id FROM cost_centers LIMIT 1), $2, $3, $4, now()`,
      [owner, status, oldId, total],
    );
  }

  await page.context().clearCookies();
  await login(page, "fiona@hexprocure.dev");
  await page.goto("/admin/agent-tokens");
  const row = (label: string) => page.getByRole("row").filter({ has: page.getByRole("link", { name: label }) });
  await expect(row("fiona Old Bot")).toContainText("Expired");
  await expect(row("fiona Cut Bot")).toContainText("Revoked");
  await expect(row("fiona Reader Bot")).toContainText("Active");
  // four agent tokens; the own user token of the not-found test is not listed
  await expect(page.locator("tbody tr")).toHaveCount(4);
  const cardOverflow = () => page.evaluate(() => Math.max(...[...document.querySelectorAll("main section")].map((s) => s.scrollWidth - s.clientWidth)));
  expect(await cardOverflow()).toBeLessThanOrEqual(0);

  await page.getByRole("link", { name: long }).click();
  await expect(page.getByTestId("agent-activity")).toBeVisible();
  expect(await cardOverflow()).toBeLessThanOrEqual(0);

  await page.goto(`/admin/agent-tokens/${oldId}`);
  await expect(page.locator('[data-fact="state"]')).toHaveText("Expired");
  await expect(page.locator('[data-fact="spent"]')).toHaveText("€5.00");
  await expect(page.locator('[data-fact="cancelled"]')).toHaveText("€2.00");
  for (const [label, state] of [["fiona Cut Bot", "Revoked"], ["fiona Reader Bot", "Active"]]) {
    await page.goto(`/admin/agent-tokens/${await tokenIdOf(label)}`);
    await expect(page.locator('[data-fact="state"]')).toHaveText(state);
  }
});
