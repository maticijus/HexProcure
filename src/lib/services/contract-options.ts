import { asc, isNull } from "drizzle-orm";
import { db } from "@/lib/db";
import { listPickableCategories } from "@/lib/services/master-data/categories";
import { costCenters, suppliers, users } from "@/lib/db/schema";

/** Pick lists for the contract form: active suppliers and cost centers, every user as a possible owner. */
export async function contractFormOptions() {
  const [supplierRows, costCenterRows, userRows, categoryRows] = await Promise.all([
    db.select({ id: suppliers.id, name: suppliers.name }).from(suppliers).where(isNull(suppliers.archivedAt)).orderBy(asc(suppliers.name)),
    db.select({ id: costCenters.id, name: costCenters.name }).from(costCenters).where(isNull(costCenters.archivedAt)).orderBy(asc(costCenters.name)),
    db.select({ id: users.id, name: users.name }).from(users).orderBy(asc(users.name)),
    listPickableCategories(),
  ]);
  return { suppliers: supplierRows, costCenters: costCenterRows, users: userRows, categories: categoryRows };
}
