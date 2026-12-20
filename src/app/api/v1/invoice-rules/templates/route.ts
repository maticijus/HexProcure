import { NextResponse } from "next/server";
import { listRuleTemplates } from "@/lib/services/invoice-rule-sets";
import { errorToResponse, getActor } from "@/lib/api/helpers";

const NO_STORE = { "cache-control": "no-store" };

export async function GET(request: Request) {
  try {
    const actor = await getActor(request);
    return NextResponse.json(await listRuleTemplates(actor.id), { headers: NO_STORE });
  } catch (error) {
    return errorToResponse(error);
  }
}
