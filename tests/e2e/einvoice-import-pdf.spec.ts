import { test, expect } from "@playwright/test";
import { login, dbQuery } from "./helpers";
import { pdfWithAttachments, xmlFixture } from "../../src/lib/einvoice/pdf-fixture.test-support";

const NUMBER = `EPDF-${Date.now()}`;

test("fiona imports a PDF with an XML invoice inside, sees the summary and the rule list, saves, and finds the PDF attached", async ({ page }) => {
  await login(page, "fiona@hexprocure.dev");
  const xml = Buffer.from(xmlFixture("cii-invoice.xml"))
    .toString("utf8")
    .replace("CII-2026-010", NUMBER)
    .replace("Meridian Parts s.r.o.", "Acme Office GmbH");
  const pdf = Buffer.from(pdfWithAttachments([{ name: "factur-x.xml", data: new TextEncoder().encode(xml) }]));

  await page.goto("/invoices/new");
  const field = page.getByTestId("einvoice-file");
  await expect(field).toHaveAttribute("accept", /^\.xml,\.pdf/);
  await field.setInputFiles({ name: `${NUMBER}.pdf`, mimeType: "application/pdf", buffer: pdf });
  await expect(page.getByTestId("einvoice-summary")).toContainText("Nothing is saved yet");

  const list = page.getByTestId("einvoice-validation");
  await expect(list).toBeVisible();
  await expect(list).toContainText("1.3.17");
  await expect(list).toContainText("does not stop the save");

  await expect(page.getByLabel("Invoice number")).toHaveValue(NUMBER);
  await page.getByRole("group", { name: "Line 1" }).getByLabel("Cost center").selectOption({ label: "IT" });
  await page.getByRole("button", { name: "Save invoice" }).click();
  await page.waitForURL(/\/invoices\/[0-9a-f-]{36}$/);

  const saved = await dbQuery<{ filename: string; mime_type: string }>(
    "SELECT a.filename, a.mime_type FROM attachments a JOIN invoices i ON i.id = a.entity_id WHERE i.number = $1",
    [NUMBER],
  );
  expect(saved.rows).toEqual([{ filename: `${NUMBER}.pdf`, mime_type: "application/pdf" }]);
});

test("a PDF without an invoice file shows its refusal and no draft", async ({ page }) => {
  await login(page, "fiona@hexprocure.dev");
  const pdf = Buffer.from(pdfWithAttachments([{ name: "notes.xml", data: new TextEncoder().encode("<a/>") }]));
  await page.goto("/invoices/new");
  await page.getByTestId("einvoice-file").setInputFiles({ name: "plain.pdf", mimeType: "application/pdf", buffer: pdf });
  await expect(page.getByText("The PDF has no attached invoice file named factur-x.xml")).toBeVisible();
  await expect(page.getByTestId("einvoice-summary")).toHaveCount(0);
});
