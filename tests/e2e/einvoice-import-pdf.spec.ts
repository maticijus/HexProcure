import { test, expect } from "@playwright/test";
import { login, dbQuery } from "./helpers";
import { MAX_PDF_BYTES } from "../../src/domain/einvoice-pdf";
import { readFileSync } from "node:fs";
import path from "node:path";

const NUMBER = `EPDF-${Date.now()}`;

/** A small PDF with one attached file and a classic cross-reference table. The content is ASCII, so a string offset is a byte offset.
 * `pad` is a run of comment lines put after the header, used to reach an exact size. */
function pdfWith(name: string, content: string, pad = ""): Buffer {
  const bodies: [number, string][] = [
    [1, "<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles 4 0 R >> >>"],
    [2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"],
    [3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>"],
    [4, `<< /Names [(${name}) 11 0 R] >>`],
    [10, `<< /Type /EmbeddedFile /Length ${content.length} >>\nstream\n${content}\nendstream`],
    [11, "<< /Type /Filespec /F (" + name + ") /UF (" + name + ") /EF << /F 10 0 R /UF 10 0 R >> >>"],
  ];
  let out = "%PDF-1.7\n" + pad;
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

/** Comment lines of exactly `length` bytes. */
function commentLines(length: number): string {
  const line = "%" + "0".repeat(1022) + "\n";
  const rest = length % line.length;
  return line.repeat(Math.floor(length / line.length)) + (rest === 0 ? "" : rest === 1 ? "\n" : "%" + "0".repeat(rest - 2) + "\n");
}

/** A PDF of exactly `size` bytes with a real invoice attached. The padding changes the digits of startxref, so it settles in a few rounds. */
function pdfOfSize(size: number): Buffer {
  const xml = readFileSync(path.join(__dirname, "../../src/lib/einvoice/__fixtures__/cii-invoice.xml"), "ascii");
  let pad = 0;
  for (let round = 0; round < 5; round++) {
    const pdf = pdfWith("factur-x.xml", xml, commentLines(pad));
    if (pdf.length === size) return pdf;
    pad += size - pdf.length;
  }
  throw new Error(`no PDF of ${size} bytes`);
}

async function importPdf(page: import("@playwright/test").Page, pdf: Buffer) {
  const res = await page.request.post("/api/v1/invoices/import", {
    headers: { origin: new URL(page.url()).origin },
    multipart: { file: { name: "big.pdf", mimeType: "application/pdf", buffer: pdf } },
  });
  return { status: res.status(), body: await res.json() };
}

// The app runs a proxy on every route, and Next keeps only the first part of a body for it (proxyClientMaxBodySize).
// A PDF at the cap must still reach the route whole.
test("a PDF of exactly 10 MiB reaches the route: the draft or a PDF refusal, never a missing file field", async ({ page }) => {
  await login(page, "fiona@hexprocure.dev");
  const pdf = pdfOfSize(MAX_PDF_BYTES);
  expect(pdf.length).toBe(10 * 1024 * 1024);
  const { status, body } = await importPdf(page, pdf);
  expect(body.error?.message).not.toBe("multipart field 'file' is required");
  if (status === 200) expect(body.source).toEqual({ container: "PDF", attachmentName: "factur-x.xml" });
  else expect({ status, rule: body.error?.details?.rule }).toEqual({ status: 400, rule: expect.stringMatching(/^PDF_/) });
});

test("a PDF of 10 MiB plus 1 byte answers 413 PDF_TOO_LARGE", async ({ page }) => {
  await login(page, "fiona@hexprocure.dev");
  const { status, body } = await importPdf(page, pdfOfSize(MAX_PDF_BYTES + 1));
  expect({ status, message: body.error?.message }).toEqual({ status: 413, message: "The PDF is larger than 10 MiB." });
});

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
