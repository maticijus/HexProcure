import { NextResponse } from "next/server";
import { assertUuid } from "@/lib/services/reads";
import { confirmBankDetails } from "@/lib/services/supplier-bank-details";
import { errorToResponse, getActor, readJson } from "@/lib/api/helpers";

/** ADMIN session only, and never the person who last changed the IBAN. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const actor = await getActor(request);
    const { id } = await params;
    assertUuid(id);
    const body = await readJson<{ iban?: unknown } | null>(request);
    return NextResponse.json(await confirmBankDetails(id, { iban: body?.iban }, actor.id), { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return errorToResponse(error);
  }
}
