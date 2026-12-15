import { NextResponse } from "next/server";
import { requireRole } from "@/lib/api/master-data-routes";
import { errorToResponse } from "@/lib/api/helpers";
import { loadStarterCategories } from "@/lib/services/master-data/categories";

export async function POST(request: Request) {
  try {
    const actor = await requireRole(request, ["ADMIN"]);
    return NextResponse.json(await loadStarterCategories(actor.id));
  } catch (error) {
    return errorToResponse(error);
  }
}
