import { NextResponse } from "next/server";
import { requireRole } from "@/lib/api/master-data-routes";
import { errorToResponse, getActor, readJson } from "@/lib/api/helpers";
import { isUuid } from "@/lib/ids";
import { DomainError } from "@/lib/services/p2p/shared";
import {
  getCategory,
  listCategorySuppliers,
  parseCategorySuppliers,
  setCategorySuppliers,
} from "@/lib/services/master-data/categories";

type Params = { params: Promise<{ id: string }> };

async function knownCategoryId(params: Params["params"]): Promise<string> {
  const { id } = await params;
  if (!isUuid(id)) throw new DomainError("NOT_FOUND", "Category not found");
  await getCategory(id);
  return id;
}

export async function GET(request: Request, { params }: Params) {
  try {
    await getActor(request);
    return NextResponse.json({ suppliers: await listCategorySuppliers(await knownCategoryId(params)) });
  } catch (error) {
    return errorToResponse(error);
  }
}

export async function POST(request: Request, { params }: Params) {
  try {
    const actor = await requireRole(request, ["ADMIN"]);
    const id = await knownCategoryId(params);
    await setCategorySuppliers(id, parseCategorySuppliers(await readJson(request)), actor.id);
    return NextResponse.json({ suppliers: await listCategorySuppliers(id) });
  } catch (error) {
    return errorToResponse(error);
  }
}
