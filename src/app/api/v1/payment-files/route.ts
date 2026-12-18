import { NextResponse } from "next/server";
import { createPaymentFile, listPaymentFiles } from "@/lib/services/payment-files";
import { parseListQuery } from "@/lib/services/reads";
import { errorToResponse, getActor, readJson } from "@/lib/api/helpers";

const NO_STORE = { "cache-control": "no-store" };

export async function GET(request: Request) {
  try {
    const actor = await getActor(request);
    const { limit, offset } = parseListQuery(request.url, "invoice");
    return NextResponse.json(await listPaymentFiles({ limit, offset }, actor.id), { headers: NO_STORE });
  } catch (error) {
    return errorToResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const actor = await getActor(request);
    const body = await readJson<{ invoiceIds?: string[]; executionDate?: string } | null>(request);
    return NextResponse.json(await createPaymentFile({ invoiceIds: body?.invoiceIds as string[], executionDate: body?.executionDate as string }, actor.id), { headers: NO_STORE });
  } catch (error) {
    return errorToResponse(error);
  }
}
