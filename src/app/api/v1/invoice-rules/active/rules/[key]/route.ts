import { NextResponse } from "next/server";
import { editRule, type RuleEdit } from "@/lib/services/invoice-rule-sets";
import { DomainError } from "@/lib/services/p2p";
import { errorToResponse, getActor } from "@/lib/api/helpers";
import { readSmallJson } from "@/lib/api/small-json";

/** The rule key (it holds a dot, `uk.due_date`) comes from the path. The body never carries a rule: only version and the members that can change. */
export async function PATCH(request: Request, { params }: { params: Promise<{ key: string }> }) {
  try {
    const actor = await getActor(request);
    const { key } = await params;
    const body = await readSmallJson(request);
    if (typeof body !== "object" || body === null || Array.isArray(body)) throw new DomainError("VALIDATION", "The body must be an object");
    return NextResponse.json(await editRule(key, body as RuleEdit, actor.id), { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return errorToResponse(error);
  }
}
