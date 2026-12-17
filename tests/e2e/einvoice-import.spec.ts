import { readFileSync } from "node:fs";
import path from "node:path";
import { test, expect, type Page } from "@playwright/test";
import { login, dbQuery } from "./helpers";

const NUMBER = `EIN-${Date.now()}`;
const fixture = (name: string) =>
  readFileSync(path.join(__dirname, "../../src/lib/einvoice/__fixtures__", name), "utf8");

async function importFile(page: Page, name: string, xml: string) {
  await page.goto("/invoices/new");
  await page.getByLabel("Import e-invoice (XML)").setInputFiles({ name, mimeType: "text/xml", buffer: Buffer.from(xml) });
  await expect(page.getByTestId("einvoice-summary")).toContainText("Nothing is saved yet");
}

test("fiona imports an e-invoice without an order, saves it and finds the file attached", async ({ page }) => {
  await login(page, "fiona@hexprocure.dev");
  const xml = fixture("ubl-invoice-no-order.xml")
    .replace("FX-2026-002", NUMBER)
    .replace("Lantern Works Ltd", "Acme Office GmbH");
  await importFile(page, `${NUMBER}.xml`, xml);

  await expect(page.getByLabel("Supplier")).toHaveValue(/[0-9a-f-]{36}/);
  await expect(page.getByLabel("Invoice number")).toHaveValue(NUMBER);
  await expect(page.getByLabel("Issue date")).toHaveValue("2026-11-02");
  const first = page.getByRole("group", { name: "Line 1" });
  await expect(first.getByLabel("Description")).toHaveValue("Desk lamp");
  await expect(first.getByLabel("Unit price")).toHaveValue("12.50");
  for (const name of ["Line 1", "Line 2"]) {
    const costCenter = page.getByRole("group", { name }).getByLabel("Cost center");
    await expect(costCenter).toHaveValue("");
    await costCenter.selectOption({ label: "IT" });
  }
  const before = await dbQuery("SELECT 1 FROM invoices WHERE number = $1", [NUMBER]);
  expect(before.rowCount).toBe(0);

  await page.getByRole("button", { name: "Save invoice" }).click();
  await page.waitForURL(/\/invoices\/[0-9a-f-]{36}$/);
  await page.goto("/attachments");
  await expect(page.getByText(`${NUMBER}.xml`)).toBeVisible();
  const saved = await dbQuery<{ due_date: string }>("SELECT due_date::text FROM invoices WHERE number = $1", [NUMBER]);
  expect(saved.rows).toEqual([{ due_date: "2026-11-30" }]);
});

test("a credit note with an unknown reference offers no save before an invoice is picked", async ({ page }) => {
  await login(page, "fiona@hexprocure.dev");
  await importFile(page, "credit.xml", fixture("ubl-credit-note.xml").replace("FX-2026-001", `${NUMBER}-NONE`));
  await expect(page.getByLabel("Invoice to credit")).toHaveValue("");
  await expect(page.getByText(`Reference in the file: ${NUMBER}-NONE`)).toBeVisible();
  await expect(page.getByRole("button", { name: /Save/ })).toHaveCount(0);
});

test("a file whose lines are all left out shows an empty line that cannot be saved", async ({ page }) => {
  await login(page, "fiona@hexprocure.dev");
  const xml = fixture("ubl-invoice-no-order.xml").replace(/(<cbc:LineExtensionAmount currencyID="EUR">)(50\.00|190\.0000)/g, "$1-$2");
  await importFile(page, "negative.xml", xml);
  const description = page.getByRole("group", { name: "Line 1" }).getByLabel("Description");
  await expect(description).toHaveValue("");
  await page.getByRole("button", { name: "Save invoice" }).click();
  await expect(page).toHaveURL(/\/invoices\/new$/);
});
