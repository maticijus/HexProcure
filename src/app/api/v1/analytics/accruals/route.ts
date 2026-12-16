import { NextResponse } from "next/server";
import { accrualsReport, type AccrualsGroupBy } from "@/lib/services/accruals";
import { DomainError } from "@/lib/services/p2p";
import { errorToResponse, getActor } from "@/lib/api/helpers";

export async function GET(request: Request) {
  try {
    const actor = await getActor(request);
    if (actor.role !== "FINANCE" && actor.role !== "ADMIN") {
      throw new DomainError("FORBIDDEN", "Requires FINANCE or ADMIN role");
    }
    const params = new URL(request.url).searchParams;
    const report = await accrualsReport({
      groupBy: (params.get("groupBy") ?? "supplier") as AccrualsGroupBy,
      asOf: params.get("asOf") ?? undefined,
    });
    return NextResponse.json(report);
  } catch (error) {
    return errorToResponse(error);
  }
}
