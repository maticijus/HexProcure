import { NextResponse } from "next/server";
import { assertUuid, getRequisition } from "@/lib/services/reads";
import { errorToResponse, getActor, readJson } from "@/lib/api/helpers";
import { parseRequisitionInput, type RequisitionBody } from "@/lib/api/requisition-input";
import { assertSession } from "@/lib/services/p2p/shared";
import { editRequisition } from "@/lib/services/p2p/requisition-lifecycle";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    await getActor(request);
    const { id } = await params;
    assertUuid(id);
    return NextResponse.json(await getRequisition(id));
  } catch (error) {
    return errorToResponse(error);
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const actor = await getActor(request);
    const { id } = await params;
    assertUuid(id);
    assertSession("Editing a requisition needs a signed-in session, not an API token");
    const input = await parseRequisitionInput(await readJson<RequisitionBody>(request));
    return NextResponse.json(await editRequisition(id, input, actor.id));
  } catch (error) {
    return errorToResponse(error);
  }
}
