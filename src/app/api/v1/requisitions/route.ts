import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requisitionLines, requisitions } from "@/lib/db/schema";
import { withIdempotency } from "@/lib/api/idempotency";
import { errorToResponse, getActor, readJson } from "@/lib/api/helpers";
import { listRequisitions, parseListQuery } from "@/lib/services/reads";
import { audit } from "@/lib/services/p2p/shared";
import { parseRequisitionInput, type RequisitionBody } from "@/lib/api/requisition-input";

export async function POST(request: Request) {
  try {
    const actor = await getActor(request);
    return await withIdempotency(request, actor, async () => {
      const input = await parseRequisitionInput(await readJson<RequisitionBody>(request));

      const result = await db.transaction(async (tx) => {
        const [req] = await tx
          .insert(requisitions)
          .values({
            requesterId: actor.id,
            supplierId: input.supplierId,
            costCenterId: input.costCenterId,
            currency: input.currency,
            clientReference: input.clientReference,
          })
          .returning();
        await tx.insert(requisitionLines).values(input.lines.map((l) => ({ requisitionId: req.id, ...l })));
        await audit(tx, "requisition", req.id, "CREATED", actor.id, {
          lineCount: input.lines.length,
        });
        return req;
      });

      return NextResponse.json({ id: result.id, status: result.status }, { status: 201 });
    });
  } catch (error) {
    return errorToResponse(error);
  }
}

export async function GET(request: Request) {
  try {
    await getActor(request);
    const query = parseListQuery(request.url, "requisition");
    const items = await listRequisitions(query);
    return NextResponse.json({ requisitions: items, limit: query.limit, offset: query.offset });
  } catch (error) {
    return errorToResponse(error);
  }
}
