import { NextResponse } from "next/server";
import { EInvoiceRefusal } from "@/domain/einvoice";
import { EInvoicePdfRefusal, MAX_PDF_BYTES } from "@/domain/einvoice-pdf";
import type { En16931Result } from "@/domain/en16931/result";
import { errorToResponse, getActor } from "@/lib/api/helpers";
import { readInWorker } from "@/lib/einvoice/read-pool";
import { einvoiceContainer, einvoiceMaxBytes } from "@/lib/invoice-upload";
import { einvoiceRefusalText, proposeEInvoiceLinks } from "@/lib/services/einvoice-import";
import { DomainError } from "@/lib/services/p2p";

/** Room for the multipart envelope around a file of the maximum size. A body over the larger cap is refused unread.
 * `experimental.proxyClientMaxBodySize` in next.config.ts must equal MAX_BODY_BYTES, or the proxy cuts the body first. */
const ENVELOPE_BYTES = 64 * 1024;
const MAX_BODY_BYTES = MAX_PDF_BYTES + ENVELOPE_BYTES;
const XML_TOO_LARGE = "The file is larger than 5 MiB.";
const pdfTooLarge = () => einvoiceRefusalText(new EInvoicePdfRefusal("PDF_TOO_LARGE"));

const refuse = (status: number, message: string) =>
  NextResponse.json({ error: { code: "VALIDATION", message } }, { status });

/** The refusal of a file the mapper could not take. The rule list rides along when the reader gave a tree. */
const refusal = (error: EInvoiceRefusal, validation?: En16931Result) =>
  NextResponse.json(
    {
      error: {
        code: "VALIDATION",
        message: einvoiceRefusalText(error),
        details: { rule: error.rule, field: error.field, ...(validation ? { validation } : {}) },
      },
    },
    { status: 400 },
  );

/** Reads an e-invoice into a draft and link proposals. Writes nothing: saving is the user's own submit. */
export async function POST(request: Request) {
  let validation: En16931Result | undefined;
  try {
    const actor = await getActor(request);
    if (actor.role !== "FINANCE" && actor.role !== "ADMIN") {
      throw new DomainError("FORBIDDEN", "Requires FINANCE or ADMIN role");
    }
    const length = request.headers.get("content-length");
    if (length === null || !/^\d+$/.test(length)) return refuse(411, "Content-Length is required");
    // Only a PDF may be this large, so the answer names the PDF cap.
    if (Number(length) > MAX_BODY_BYTES) return refuse(413, pdfTooLarge());

    const form = await request.formData().catch(() => null);
    const file = form?.get("file");
    if (!(file instanceof File)) return refuse(400, "multipart field 'file' is required");

    // The bytes decide the container, never the declared type or the name.
    const container = einvoiceContainer(new Uint8Array(await file.slice(0, 5).arrayBuffer()));
    if (file.size > einvoiceMaxBytes(container)) {
      return refuse(413, container === "PDF" ? pdfTooLarge() : XML_TOO_LARGE);
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const outcome = await readInWorker(actor.id, bytes, "import");
    if (outcome.status === "busy") {
      throw new DomainError("RATE_LIMITED", "Too many files are waiting to be read. Try again shortly.");
    }
    if (outcome.status === "limit") return refusal(new EInvoiceRefusal("TIME_LIMIT"));
    const read = outcome.value;
    if (!read.ok) {
      if (read.kind === "XML") return refusal(new EInvoiceRefusal(read.rule, read.field), read.validation);
      if (read.kind === "ERROR") throw Object.assign(new Error(), { name: read.name });
      // `cause` is set only for a defect the reader turned into PDF_DAMAGED: log its name, never a value of the file.
      if (read.cause) console.error("PDF e-invoice reader failed", read.cause);
      return NextResponse.json(
        {
          error: {
            code: "VALIDATION",
            message: einvoiceRefusalText(new EInvoicePdfRefusal(read.rule)),
            details: { rule: read.rule },
          },
        },
        { status: 400 },
      );
    }
    validation = read.validation;
    const { draft, attachmentName } = read;
    const proposals = await proposeEInvoiceLinks(draft);
    return NextResponse.json({ draft, proposals, validation, source: { container, attachmentName } });
  } catch (error) {
    // The link proposal refuses too: it needs the database, so it runs after the read.
    if (error instanceof EInvoiceRefusal) return refusal(error, validation);
    if (error instanceof DomainError) return errorToResponse(error);
    // A database error carries its parameters, which here come from the file: log the name only.
    console.error("E-invoice import failed", error instanceof Error ? error.name : "Error");
    return NextResponse.json({ error: { code: "INTERNAL", message: "Internal server error" } }, { status: 500 });
  }
}
