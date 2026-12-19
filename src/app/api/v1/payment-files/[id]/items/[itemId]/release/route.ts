import { NextResponse } from "next/server";
import { releasePaymentFileItem } from "@/lib/services/payment-files";
import { assertUuid } from "@/lib/services/reads";
import { errorToResponse, getActor, readJson } from "@/lib/api/helpers";

export async function POST(request: Request, { params }: { params: Promise<{ id: string; itemId: string }> }) {
  try {
    const actor = await getActor(request);
    const { id, itemId } = await params;
    assertUuid(id);
    assertUuid(itemId);
    const body = await readJson<{ reason?: string } | null>(request);
    return NextResponse.json(await releasePaymentFileItem(id, itemId, { reason: body?.reason as string }, actor.id), { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return errorToResponse(error);
  }
}
