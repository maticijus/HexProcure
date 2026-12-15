import { csvImportRoute } from "@/lib/api/master-data-routes";
import { importCategories, MAX_IMPORT_BYTES } from "@/lib/services/master-data/csv-import";

export const POST = csvImportRoute(importCategories, MAX_IMPORT_BYTES);
