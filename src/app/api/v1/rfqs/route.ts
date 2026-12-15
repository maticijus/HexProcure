import { NextResponse } from "next/server";
import { errorToResponse, getActor, readJson } from "@/lib/api/helpers";
import { withIdempotency } from "@/lib/api/idempotency";
import { parseListQuery } from "@/lib/services/reads";
import { createRfq, listRfqs, parseRfqInput, type RfqInput, type RfqListQuery } from "@/lib/services/sourcing";

export async function POST(request: Request) {
  try {
    const actor = await getActor(request);
    return await withIdempotency(request, actor, async () => {
      const input = parseRfqInput(await readJson(request)) as RfqInput;
      return NextResponse.json(await createRfq(input, actor.id), { status: 201 });
    });
  } catch (error) {
    return errorToResponse(error);
  }
}

export async function GET(request: Request) {
  try {
    await getActor(request);
    const query = parseListQuery(request.url, "rfq");
    const rfqs = await listRfqs({ ...query, status: query.status as RfqListQuery["status"] });
    return NextResponse.json({ rfqs, limit: query.limit, offset: query.offset });
  } catch (error) {
    return errorToResponse(error);
  }
}
