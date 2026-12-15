import { NextResponse } from "next/server";
import { errorToResponse, getActor } from "@/lib/api/helpers";
import { rfqAction } from "@/lib/api/rfq-routes";
import { assertUuid } from "@/lib/services/reads";
import { getRfq, parseRfqInput, updateRfq } from "@/lib/services/sourcing";

type Params = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Params) {
  try {
    await getActor(request);
    const { id } = await params;
    assertUuid(id);
    return NextResponse.json(await getRfq(id));
  } catch (error) {
    return errorToResponse(error);
  }
}

export const PATCH = rfqAction(async ({ id, actor, body }) => updateRfq(id, parseRfqInput(await body(), true), actor.id));
