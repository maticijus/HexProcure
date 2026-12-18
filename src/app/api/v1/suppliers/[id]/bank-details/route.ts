import { NextResponse } from "next/server";
import { assertUuid } from "@/lib/services/reads";
import { getBankDetails, setBankDetails } from "@/lib/services/supplier-bank-details";
import { errorToResponse, getActor, readJson } from "@/lib/api/helpers";

const NO_STORE = { "cache-control": "no-store" };

/** FINANCE or ADMIN session only. GET and PUT return the full IBAN, and so do the supplier admin page and a downloaded payment file. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const actor = await getActor(request);
    const { id } = await params;
    assertUuid(id);
    return NextResponse.json(await getBankDetails(id, actor.id), { headers: NO_STORE });
  } catch (error) {
    return errorToResponse(error);
  }
}

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const actor = await getActor(request);
    const { id } = await params;
    assertUuid(id);
    const body = await readJson<{ iban?: unknown } | null>(request);
    return NextResponse.json(await setBankDetails(id, { iban: body?.iban }, actor.id), { headers: NO_STORE });
  } catch (error) {
    return errorToResponse(error);
  }
}
