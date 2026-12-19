import { NextResponse } from "next/server";
import { applyRuleTemplate, getActiveRuleSet, turnOffRuleSet } from "@/lib/services/invoice-rule-sets";
import { DomainError } from "@/lib/services/p2p";
import { errorToResponse, getActor } from "@/lib/api/helpers";
import { readSmallJson } from "@/lib/api/small-json";

const NO_STORE = { "cache-control": "no-store" };

export async function GET(request: Request) {
  try {
    const actor = await getActor(request);
    const set = await getActiveRuleSet(actor.id);
    if (!set) throw new DomainError("NOT_FOUND", "No invoice rule set is active");
    return NextResponse.json(set, { headers: NO_STORE });
  } catch (error) {
    return errorToResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const actor = await getActor(request);
    const body = await readSmallJson(request);
    if (typeof body !== "object" || body === null || Array.isArray(body)) throw new DomainError("VALIDATION", "The body must be an object");
    const { templateKey, replace } = body as { templateKey?: unknown; replace?: unknown };
    return NextResponse.json(await applyRuleTemplate(templateKey, { replace }, actor.id), { status: 201, headers: NO_STORE });
  } catch (error) {
    return errorToResponse(error);
  }
}

export async function DELETE(request: Request) {
  try {
    const actor = await getActor(request);
    return NextResponse.json(await turnOffRuleSet(actor.id), { headers: NO_STORE });
  } catch (error) {
    return errorToResponse(error);
  }
}
