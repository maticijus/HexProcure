import { NextResponse } from "next/server";
import { assertUuid } from "@/lib/services/reads";
import { withIdempotency } from "./idempotency";
import { errorToResponse, getActor, readJson } from "./helpers";

type Actor = Awaited<ReturnType<typeof getActor>>;
type Params = { params: Promise<{ id: string }> };

/** POST sub-action on one RFQ: authenticates, validates the id, runs the service and maps errors. */
export function rfqAction(
  run: (call: { id: string; actor: Actor; body: () => Promise<unknown> }) => Promise<unknown>,
  successStatus = 200,
  idempotent = false,
) {
  return async function POST(request: Request, { params }: Params) {
    try {
      const actor = await getActor(request);
      const { id } = await params;
      assertUuid(id);
      const handle = async () => NextResponse.json(await run({ id, actor, body: () => readJson(request) }), { status: successStatus });
      return await (idempotent ? withIdempotency(request, actor, handle) : handle());
    } catch (error) {
      return errorToResponse(error);
    }
  };
}
