// The language of a request comes from its locale cookie. Runs against the real server, so nothing about
// the request-scoped cell is mocked.
import { readFileSync } from "node:fs";
import path from "node:path";
import { test, expect, type Browser } from "@playwright/test";
import { en } from "../../src/lib/i18n/en";
import { pirate } from "../../src/lib/i18n/locales/pirate";
import { login } from "./helpers";

const COOKIE = "hexprocure_locale";
const baseURL = process.env.E2E_BASE_URL ?? `http://localhost:${process.env.E2E_PORT ?? 3100}`;

async function contextWith(browser: Browser, locale: string | null, email?: string) {
  const context = await browser.newContext({ baseURL });
  if (email) {
    const page = await context.newPage();
    await login(page, email);
    await page.close();
  }
  if (locale) await context.addCookies([{ name: COOKIE, value: locale, url: baseURL }]);
  return context;
}

const escaped = (s: string) => s.replace(/&/g, "&amp;").replace(/'/g, "&#x27;").replace(/"/g, "&quot;");

test("requests at the same time each get their own language, in server and client components", async ({ browser }) => {
  const pirates = await contextWith(browser, "pirate", "admin@hexprocure.dev");
  const english = await contextWith(browser, "en", "admin@hexprocure.dev");
  // nav.* is rendered by the client app shell, lang by the server root layout.
  const nav = (label: string) => `title="${escaped(label)}"`;
  const check = async (who: "pirate" | "en") => {
    const res = await (who === "pirate" ? pirates : english).request.get("/dashboard");
    const html = await res.text();
    const mine = who === "pirate" ? pirate.messages : en;
    const theirs = who === "pirate" ? en : pirate.messages;
    expect(html).toContain(`lang="${who === "pirate" ? "en-x-pirate" : "en"}"`);
    expect(html).toContain(nav(mine["nav.purchase_orders"]!));
    expect(html).not.toContain(nav(theirs["nav.purchase_orders"]!));
  };
  for (let round = 0; round < 3; round++) {
    await Promise.all(Array.from({ length: 20 }, (_, i) => check(i % 2 ? "pirate" : "en")));
  }
  await pirates.close();
  await english.close();
});

test("a client page rendered by the server follows the cookie too", async ({ browser }) => {
  const pirates = await contextWith(browser, "pirate", "rita@hexprocure.dev");
  const english = await contextWith(browser, "en", "rita@hexprocure.dev");
  const heading = (label: string) => `>${escaped(label)}</h1>`;
  const check = async (who: "pirate" | "en") => {
    const html = await (await (who === "pirate" ? pirates : english).request.get("/requisitions/new")).text();
    const mine = who === "pirate" ? pirate.messages : en;
    const theirs = who === "pirate" ? en : pirate.messages;
    expect(html).toContain(heading(mine["requisitions.new_requisition"]!));
    expect(html).not.toContain(heading(theirs["requisitions.new_requisition"]!));
  };
  for (let round = 0; round < 3; round++) {
    await Promise.all(Array.from({ length: 20 }, (_, i) => check(i % 2 ? "pirate" : "en")));
  }
  await pirates.close();
  await english.close();
});

test("the signed-out login page follows the cookie and ignores an unknown value", async ({ browser }) => {
  for (const [value, lang, button] of [
    ["pirate", "en-x-pirate", pirate.messages["login.sign_in"]!],
    ["xx-unknown-value", "en", en["login.sign_in"]],
    ["constructor", "en", en["login.sign_in"]],
  ]) {
    const context = await contextWith(browser, value);
    const html = await (await context.request.get("/login")).text();
    expect(html).toContain(`lang="${lang}"`);
    expect(html).toContain(escaped(button));
    expect(html).not.toContain("xx-unknown-value");
    await context.close();
  }
});

test("the switch sets an HttpOnly cookie and reloads in that language", async ({ browser }) => {
  const context = await contextWith(browser, null);
  const page = await context.newPage();
  await page.goto("/login");
  const group = page.getByRole("group", { name: "Language" });
  await group.getByRole("button", { name: "Pirate English" }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "en-x-pirate");
  const cookie = (await context.cookies()).find((c) => c.name === COOKIE);
  expect(cookie).toMatchObject({ value: "pirate", httpOnly: true, sameSite: "Lax", path: "/" });
  for (const button of await page.getByRole("group").getByRole("button").all()) {
    expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(24);
  }
  await context.close();
});

test("the rule template page says rule texts are in English, only for another locale", async ({ browser }) => {
  for (const locale of ["en", "pirate"]) {
    const context = await contextWith(browser, locale, "admin@hexprocure.dev");
    const page = await context.newPage();
    await page.goto("/admin/invoice-rules");
    await expect(page.getByTestId("rules-disclaimer")).toBeVisible();
    await expect(page.getByTestId("rule-texts-english")).toHaveCount(locale === "en" ? 0 : 1);
    await context.close();
  }
});

test("an invoice with a file check says rule texts are in English, only for another locale", async ({ browser }) => {
  const number = `LOC-${Date.now()}`;
  const xml = readFileSync(path.join(__dirname, "../../src/lib/einvoice/__fixtures__/ubl-invoice-no-order.xml"), "utf8")
    .replace("FX-2026-002", number)
    .replace("Lantern Works Ltd", "Acme Office GmbH");
  const context = await contextWith(browser, null, "fiona@hexprocure.dev");
  const page = await context.newPage();
  await page.goto("/invoices/new");
  await page.getByLabel("Import e-invoice (XML)").setInputFiles({ name: `${number}.xml`, mimeType: "text/xml", buffer: Buffer.from(xml) });
  await expect(page.getByTestId("einvoice-summary")).toBeVisible();
  for (const name of ["Line 1", "Line 2"]) {
    await page.getByRole("group", { name }).getByLabel("Cost center").selectOption({ label: "IT" });
  }
  await page.getByRole("button", { name: "Save invoice" }).click();
  await page.waitForURL(/\/invoices\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId("einvoice-check")).toBeVisible();
  await expect(page.getByTestId("rule-texts-english")).toHaveCount(0);

  await context.addCookies([{ name: COOKIE, value: "pirate", url: baseURL }]);
  await page.reload();
  await expect(page.getByTestId("einvoice-check")).toBeVisible();
  await expect(page.getByTestId("rule-texts-english")).toHaveCount(1);
  await context.close();
});
