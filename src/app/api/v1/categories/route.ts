import { collectionRoutes, requireRole } from "@/lib/api/master-data-routes";
import { withIdempotency } from "@/lib/api/idempotency";
import { errorToResponse } from "@/lib/api/helpers";
import { categoryResource } from "@/lib/services/master-data";

const routes = collectionRoutes(categoryResource);

export const GET = routes.GET;

export async function POST(request: Request) {
  try {
    const actor = await requireRole(request, categoryResource.editRoles);
    return await withIdempotency(request, actor, () => routes.POST(request));
  } catch (error) {
    return errorToResponse(error);
  }
}
