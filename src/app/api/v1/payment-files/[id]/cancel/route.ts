import { NextResponse } from "next/server";
import { cancelPaymentFile } from "@/lib/services/payment-files";
import { assertUuid } from "@/lib/services/reads";
import { errorToResponse, getActor } from "@/lib/api/helpers";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const actor = await getActor(request);
    const { id } = await params;
    assertUuid(id);
    return NextResponse.json(await cancelPaymentFile(id, actor.id), { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return errorToResponse(error);
  }
}
