import { NextResponse } from "next/server";
import { errorToResponse, getActor } from "@/lib/api/helpers";
import { DomainError } from "@/lib/services/p2p/shared";
import { listAuditLog, parseAuditLogQuery } from "@/lib/services/audit-log";

/** Human ADMIN only: tokens are refused earlier because the route is null in ROUTE_SCOPES. */
export async function GET(request: Request) {
  try {
    const actor = await getActor(request);
    if (actor.role !== "ADMIN") throw new DomainError("FORBIDDEN", "Requires ADMIN role");
    return NextResponse.json(await listAuditLog(parseAuditLogQuery(new URL(request.url).searchParams)));
  } catch (error) {
    return errorToResponse(error);
  }
}
