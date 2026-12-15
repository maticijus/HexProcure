import { NextResponse } from "next/server";
import { asc } from "drizzle-orm";
import { db } from "@/lib/db";
import { orderTemplates } from "@/lib/db/schema";
import { assertPickable } from "@/lib/services/master-data/pickable";
import { assertCategoriesPickable } from "@/lib/services/master-data/categories";
import { isUuid } from "@/lib/ids";
import { createOrderTemplate } from "@/lib/services/recurring";
import { errorToResponse, getActor, readJson } from "@/lib/api/helpers";

interface LineBody { description?: string; quantity?: number; unitPriceMinor?: number; kind?: string; categoryId?: unknown }

export async function GET(request: Request) {
  try {
    await getActor(request);
    const rows = await db.select().from(orderTemplates).orderBy(asc(orderTemplates.name));
    return NextResponse.json({ templates: rows });
  } catch (error) {
    return errorToResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const actor = await getActor(request);
    const body = await readJson<{
      name?: string;
      supplierId?: string;
      costCenterId?: string;
      cadence?: "MONTHLY" | "QUARTERLY" | "YEARLY";
      nextRunDate?: string;
      lines?: LineBody[];
    }>(request);

    if (!body.supplierId || !body.costCenterId || !body.cadence) {
      return NextResponse.json(
        { error: { code: "VALIDATION", message: "supplierId, costCenterId and cadence are required" } },
        { status: 400 },
      );
    }
    await assertPickable(body.supplierId, body.costCenterId);
    const lines = (body.lines ?? []).filter((l) => l.description?.trim());
    const categoryIds = lines.flatMap((l) => (l.categoryId == null ? [] : [l.categoryId]));
    if (categoryIds.some((c) => typeof c !== "string" || !isUuid(c))) {
      return NextResponse.json({ error: { code: "VALIDATION", message: "categoryId must be a valid id" } }, { status: 400 });
    }
    await assertCategoriesPickable(categoryIds as string[]);
    const template = await createOrderTemplate({
      name: body.name ?? body.lines?.[0]?.description ?? "Recurring order",
      requesterId: actor.id,
      supplierId: body.supplierId,
      costCenterId: body.costCenterId,
      cadence: body.cadence,
      nextRunDate: body.nextRunDate,
      lines: lines.map((l) => ({
        description: l.description!.trim(),
        quantity: l.quantity ?? 1,
        unitPriceMinor: l.unitPriceMinor ?? 0,
        kind: l.kind === "SERVICE" ? "SERVICE" : "GOODS",
        categoryId: (l.categoryId as string | null | undefined) ?? null,
      })),
    });
    return NextResponse.json({ id: template.id }, { status: 201 });
  } catch (error) {
    return errorToResponse(error);
  }
}
