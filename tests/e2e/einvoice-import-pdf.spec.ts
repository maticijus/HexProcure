import { test, expect } from "@playwright/test";
import { login, dbQuery } from "./helpers";
import { readFileSync } from "node:fs";
import path from "node:path";

const NUMBER = `EPDF-${Date.now()}`;

/** A small PDF with one attached file and a classic cross-reference table. The content is ASCII, so a string offset is a byte offset. */
function pdfWith(name: string, content: string): Buffer {
  const bodies: [number, string][] = [
    [1, "<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles 4 0 R >> >>"],
    [2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"],
    [3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>"],
    [4, `<< /Names [(${name}) 11 0 R] >>`],
    [10, `<< /Type /EmbeddedFile /Length ${content.length} >>\nstream\n${content}\nendstream`],
    [11, "<< /Type /Filespec /F (" + name + ") /UF (" + name + ") /EF << /F 10 0 R /UF 10 0 R >> >>"],
  ];
  let out = "%PDF-1.7\n";
  const offsets = new Map<number, number>();
  for (const [num, body] of bodies) {
    offsets.set(num, out.length);
    out += `${num} 0 obj\n${body}\nendobj\n`;
  }
  const entry = (n: number) => `${String(offsets.get(n)).padStart(10, "0")} 00000 n \n`;
  const xref = out.length;
  out += "xref\n0 5\n0000000000 65535 f \n" + [1, 2, 3, 4].map(entry).join("");
  out += "10 2\n" + entry(10) + entry(11);
  out += `trailer\n<< /Size 12 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

test("fiona imports a PDF with an XML invoice inside, sees the summary and the rule list, saves, and finds the PDF attached", async ({ page }) => {
  await login(page, "fiona@hexprocure.dev");
  const xml = readFileSync(path.join(__dirname, "../../src/lib/einvoice/__fixtures__/cii-invoice.xml"), "ascii")
    .replace("CII-2026-010", NUMBER)
    .replace("Meridian Parts s.r.o.", "Acme Office GmbH");
  const pdf = pdfWith("factur-x.xml", xml);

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
  const pdf = pdfWith("notes.xml", "<a/>");
  await page.goto("/invoices/new");
  await page.getByTestId("einvoice-file").setInputFiles({ name: "plain.pdf", mimeType: "application/pdf", buffer: pdf });
  await expect(page.getByText("The PDF has no attached invoice file named factur-x.xml")).toBeVisible();
  await expect(page.getByTestId("einvoice-summary")).toHaveCount(0);
});
