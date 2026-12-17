import { NextResponse } from "next/server";
import { assertUuid, getInvoice } from "@/lib/services/reads";
import { DomainError, setInvoiceTerms } from "@/lib/services/p2p";
import { errorToResponse, getActor, readJson } from "@/lib/api/helpers";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    await getActor(request);
    const { id } = await params;
    assertUuid(id);
    return NextResponse.json(await getInvoice(id));
  } catch (error) {
    return errorToResponse(error);
  }
}

const TERMS_KEYS = ["issueDate", "dueDate", "paymentTermsDays"] as const;

/** Payment terms: issueDate, dueDate (ISO dates, null clears) and paymentTermsDays (0 to 365). Session only. */
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const actor = await getActor(request);
    const { id } = await params;
    assertUuid(id);
    const body = await readJson<Record<string, unknown> | null>(request);
    if (!body || typeof body !== "object" || Array.isArray(body) || !TERMS_KEYS.some((k) => k in body)) {
      throw new DomainError("VALIDATION", "issueDate, dueDate or paymentTermsDays is required");
    }
    const patch = Object.fromEntries(TERMS_KEYS.filter((k) => k in body).map((k) => [k, body[k]]));
    return NextResponse.json(await setInvoiceTerms(id, patch, actor.id));
  } catch (error) {
    return errorToResponse(error);
  }
}
