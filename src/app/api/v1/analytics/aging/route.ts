import { NextResponse } from "next/server";
import { agingReport } from "@/lib/services/payables";
import { DomainError } from "@/lib/services/p2p";
import { errorToResponse, getActor } from "@/lib/api/helpers";
import { agingToCsv } from "./csv";

export async function GET(request: Request) {
  try {
    const actor = await getActor(request);
    if (actor.role !== "FINANCE" && actor.role !== "ADMIN") {
      throw new DomainError("FORBIDDEN", "Requires FINANCE or ADMIN role");
    }
    const format = new URL(request.url).searchParams.get("format");
    if (format !== null && format !== "csv") {
      throw new DomainError("VALIDATION", "format must be csv");
    }
    const report = await agingReport();
    if (format !== "csv") return NextResponse.json(report, { headers: { "cache-control": "no-store" } });
    return new Response(agingToCsv(report.currencies), {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="aging-${report.asOf}.csv"`,
        "x-content-type-options": "nosniff",
        "cache-control": "no-store",
      },
    });
  } catch (error) {
    return errorToResponse(error);
  }
}
