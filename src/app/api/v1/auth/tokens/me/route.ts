import { NextResponse } from "next/server";
import { describeOwnToken } from "@/lib/services/token-self";
import { DomainError } from "@/lib/services/p2p";
import { errorToResponse, getActor } from "@/lib/api/helpers";

export async function GET(request: Request) {
  try {
    const actor = await getActor(request);
    if (!actor.token) throw new DomainError("FORBIDDEN", "Only API token requests can read token metadata");
    return NextResponse.json(await describeOwnToken(actor.token.id));
  } catch (error) {
    return errorToResponse(error);
  }
}
