import { NextResponse } from "next/server";
import { EInvoiceRefusal, mapEInvoice, MAX_EINVOICE_BYTES } from "@/domain/einvoice";
import { errorToResponse, getActor } from "@/lib/api/helpers";
import { readEInvoiceXml } from "@/lib/einvoice/xml-tree";
import { einvoiceFileProblem } from "@/lib/invoice-upload";
import { einvoiceRefusalText, proposeEInvoiceLinks } from "@/lib/services/einvoice-import";
import { DomainError } from "@/lib/services/p2p";

/** Room for the multipart envelope around a file of the maximum size. */
const MAX_BODY_BYTES = MAX_EINVOICE_BYTES + 64 * 1024;
const TOO_LARGE = "The file is larger than 5 MiB.";

const refuse = (status: number, message: string) =>
  NextResponse.json({ error: { code: "VALIDATION", message } }, { status });

/** Reads an e-invoice into a draft and link proposals. Writes nothing: saving is the user's own submit. */
export async function POST(request: Request) {
  try {
    const actor = await getActor(request);
    if (actor.role !== "FINANCE" && actor.role !== "ADMIN") {
      throw new DomainError("FORBIDDEN", "Requires FINANCE or ADMIN role");
    }
    const length = request.headers.get("content-length");
    if (length === null || !/^\d+$/.test(length)) return refuse(411, "Content-Length is required");
    if (Number(length) > MAX_BODY_BYTES) return refuse(413, TOO_LARGE);

    const form = await request.formData().catch(() => null);
    const file = form?.get("file");
    if (!(file instanceof File)) return refuse(400, "multipart field 'file' is required");
    const problem = einvoiceFileProblem(file);
    if (problem) return refuse(problem.code === "FILE_TOO_LARGE" ? 413 : 400, problem.message);

    const draft = mapEInvoice(readEInvoiceXml(new Uint8Array(await file.arrayBuffer())));
    const proposals = await proposeEInvoiceLinks(draft);
    return NextResponse.json({ draft, proposals });
  } catch (error) {
    if (error instanceof EInvoiceRefusal) {
      return NextResponse.json(
        {
          error: {
            code: "VALIDATION",
            message: einvoiceRefusalText(error),
            details: { rule: error.rule, field: error.field },
          },
        },
        { status: 400 },
      );
    }
    if (error instanceof DomainError) return errorToResponse(error);
    // A database error carries its parameters, which here come from the file: log the name only.
    console.error("E-invoice import failed", error instanceof Error ? error.name : "Error");
    return NextResponse.json({ error: { code: "INTERNAL", message: "Internal server error" } }, { status: 500 });
  }
}
