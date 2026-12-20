import { readFileSync } from "node:fs";
import path from "node:path";
import { test, expect } from "@playwright/test";
import { login } from "./helpers";

const NUMBER = `EIC-${Date.now()}`;

test("fiona imports an own e-invoice file, saves, and the invoice page shows the file part with its count line", async ({ page }) => {
  await login(page, "fiona@hexprocure.dev");
  const xml = readFileSync(path.join(__dirname, "../../src/lib/einvoice/__fixtures__/ubl-invoice-no-order.xml"), "utf8")
    .replace("FX-2026-002", NUMBER)
    .replace("Lantern Works Ltd", "Acme Office GmbH");
  await page.goto("/invoices/new");
  await page.getByLabel("Import e-invoice (XML)").setInputFiles({ name: `${NUMBER}.xml`, mimeType: "text/xml", buffer: Buffer.from(xml) });
  await expect(page.getByTestId("einvoice-summary")).toContainText("Nothing is saved yet");
  for (const name of ["Line 1", "Line 2"]) {
    await page.getByRole("group", { name }).getByLabel("Cost center").selectOption({ label: "IT" });
  }
  await page.getByRole("button", { name: "Save invoice" }).click();
  await page.waitForURL(/\/invoices\/[0-9a-f-]{36}$/);

  const filePart = page.getByTestId("einvoice-check");
  await expect(filePart).toBeVisible();
  await expect(filePart).toContainText(/\d+ rules run, release 1\.3\.17 of the rule files, \d+ rules failed\./);
  await expect(filePart).toContainText("The file check does not block approval.");
});
