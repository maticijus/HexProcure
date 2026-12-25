import { NextResponse } from "next/server";
import { getAgentActivity } from "@/lib/services/agent-activity";
import { errorToResponse, getActor } from "@/lib/api/helpers";
import { DomainError } from "@/lib/services/p2p/shared";

const refused = () => new DomainError("FORBIDDEN", "This endpoint needs a signed-in session; API tokens are refused");

/** A signed-in person only. Every Authorization header is a 403, a malformed one too. getActor still
 *  runs first, so that an agent token asking is counted like any other scope refusal. */
async function sessionReader(request: Request) {
  const actor = await getActor(request).catch((error) => {
    throw error instanceof DomainError && error.code === "UNAUTHENTICATED" ? refused() : error;
  });
  if (actor.token) throw refused();
  return actor;
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const reader = await sessionReader(request);
    const { id } = await params;
    return NextResponse.json(await getAgentActivity(reader, id, new URL(request.url).searchParams));
  } catch (error) {
    return errorToResponse(error);
  }
}
