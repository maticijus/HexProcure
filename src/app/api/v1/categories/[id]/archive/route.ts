import { archiveRoute } from "@/lib/api/master-data-routes";
import { categoryResource } from "@/lib/services/master-data";

export const POST = archiveRoute(categoryResource);
