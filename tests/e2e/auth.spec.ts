import { test, expect } from "@playwright/test";
import { createHash, randomBytes } from "node:crypto";
import { dbQuery, login } from "./helpers";

test.describe("auth round-trip", () => {
  test("wrong credentials show an inline error and stay on /login", async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Email").fill("rita@hexprocure.dev");
    await page.getByLabel("Password").fill("definitely-wrong");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByTestId("login-error")).toBeVisible();
    expect(new URL(page.url()).pathname).toBe("/login");
  });

  test("unauthenticated page visit redirects to /login", async ({ page }) => {
    await page.goto("/requisitions");
    await page.waitForURL("**/login");
  });

  test("valid login lands on dashboard and session survives reload", async ({ page }) => {
    await login(page, "rita@hexprocure.dev");
    await expect(page.getByRole("heading", { name: "Welcome back, Rita" })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("heading", { name: "Welcome back, Rita" })).toBeVisible();
  });

  test("root redirects to /login when signed out", async ({ page }) => {
    await page.goto("/");
    await page.waitForURL("**/login");
  });

  test("root redirects to /dashboard when signed in", async ({ page }) => {
    await login(page, "rita@hexprocure.dev");
    await page.goto("/");
    await page.waitForURL("**/dashboard");
    await expect(page.getByRole("heading", { name: "Welcome back, Rita" })).toBeVisible();
  });

  test("logout ends the session", async ({ page }) => {
    await login(page, "rita@hexprocure.dev");
    await page.getByRole("button", { name: "Sign out" }).click();
    await page.waitForURL("**/login");
    await page.goto("/dashboard");
    await page.waitForURL("**/login");
  });
});

/** A user with no password and a live one-time token, as the mail would deliver it. */
async function userWithToken(purpose: "PASSWORD_RESET" | "INVITATION") {
  const email = `e2e-${purpose.toLowerCase()}-${Date.now()}@hexprocure.dev`;
  const token = randomBytes(32).toString("base64url");
  await dbQuery(
    `WITH u AS (INSERT INTO users (name, email, role) VALUES ('E2E Link', $1, 'REQUESTER') RETURNING id)
     INSERT INTO auth_tokens (user_id, purpose, token_hash, expires_at) SELECT id, $2, $3, now() + interval '1 hour' FROM u`,
    [email, purpose, createHash("sha256").update(token).digest("hex")],
  );
  return { email, token };
}

test.describe("password reset and invitation links", () => {
  test("/login links to the forgot password page, which answers the same for any email", async ({ page }) => {
    await page.goto("/login");
    await page.getByRole("link", { name: "Forgot your password?" }).click();
    await page.waitForURL("**/forgot-password");
    await page.getByLabel("Email").fill("nobody-here@hexprocure.dev");
    await page.getByRole("button", { name: "Send reset link" }).click();
    await expect(page.getByTestId("forgot-sent")).toContainText("If that email has an account");
  });

  test("a reset link sets the password once, then the user signs in", async ({ page }) => {
    const { email, token } = await userWithToken("PASSWORD_RESET");
    await page.goto(`/reset-password#token=${token}`);
    await page.getByLabel("New password").fill("a-brand-new-pass");
    await page.getByRole("button", { name: "Set password" }).click();
    await expect(page.getByTestId("set-password-done")).toBeVisible();

    await page.goto("/login");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill("a-brand-new-pass");
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL("**/dashboard");

    await page.context().clearCookies();
    await page.goto(`/reset-password#token=${token}`);
    await page.getByLabel("New password").fill("another-new-pass");
    await page.getByRole("button", { name: "Set password" }).click();
    await expect(page.getByTestId("set-password-error")).toContainText("invalid or has expired");
  });

  test("an invitation link lets a new user choose a password and sign in", async ({ page }) => {
    const { email, token } = await userWithToken("INVITATION");
    await page.goto(`/accept-invite#token=${token}`);
    await page.getByLabel("New password").fill("my-invited-pass");
    await page.getByRole("button", { name: "Set password" }).click();
    await expect(page.getByTestId("set-password-done")).toBeVisible();
    await page.goto("/login");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill("my-invited-pass");
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL("**/dashboard");
  });

  test("the token leaves the address bar once the page has read it, and the form still works", async ({ page }) => {
    const { token } = await userWithToken("PASSWORD_RESET");
    await page.goto(`/reset-password#token=${token}`);
    await expect(page.getByLabel("New password")).toBeVisible();
    await expect.poll(() => new URL(page.url()).hash).toBe("");
    await page.getByLabel("New password").fill("a-brand-new-pass");
    await page.getByRole("button", { name: "Set password" }).click();
    await expect(page.getByTestId("set-password-done")).toBeVisible();

    const invite = await userWithToken("INVITATION");
    await page.goto(`/accept-invite#token=${invite.token}`);
    await expect(page.getByLabel("New password")).toBeVisible();
    await expect.poll(() => new URL(page.url()).hash).toBe("");
  });

  test("a page opened without a token says the link is incomplete", async ({ page }) => {
    await page.goto("/reset-password");
    await expect(page.getByText("This link is incomplete or already used")).toBeVisible();
  });
});
