import { NextResponse } from "next/server";
import { resetRule } from "@/lib/services/invoice-rule-sets";
import { DomainError } from "@/lib/services/p2p";
import { errorToResponse, getActor } from "@/lib/api/helpers";
import { readSmallJson } from "@/lib/api/small-json";

export async function POST(request: Request, { params }: { params: Promise<{ key: string }> }) {
  try {
    const actor = await getActor(request);
    const { key } = await params;
    const body = await readSmallJson(request);
    if (typeof body !== "object" || body === null || Array.isArray(body)) throw new DomainError("VALIDATION", "The body must be an object");
    return NextResponse.json(await resetRule(key, { version: (body as { version?: unknown }).version }, actor.id), { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return errorToResponse(error);
  }
}
