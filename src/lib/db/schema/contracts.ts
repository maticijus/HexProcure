import { sql } from "drizzle-orm";
import { bigint, boolean, check, date, index, integer, pgEnum, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { CONTRACT_TYPES, STORED_STATUSES } from "@/domain/contracts";
import { categories, costCenters, suppliers, users } from "../schema";

export const contractType = pgEnum("contract_type", CONTRACT_TYPES);
export const contractStatus = pgEnum("contract_status", STORED_STATUSES);

export const contracts = pgTable(
  "contracts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    number: text("number").notNull().unique(),
    supplierId: uuid("supplier_id")
      .notNull()
      .references(() => suppliers.id),
    title: text("title").notNull(),
    type: contractType("type").notNull(),
    status: contractStatus("status").notNull().default("DRAFT"),
    startDate: date("start_date", { mode: "string" }).notNull(),
    endDate: date("end_date", { mode: "string" }),
    noticePeriodDays: integer("notice_period_days"),
    autoRenew: boolean("auto_renew").notNull().default(false),
    renewalTermMonths: integer("renewal_term_months"),
    totalValueMinor: bigint("total_value_minor", { mode: "number" }),
    currency: text("currency").notNull().default("EUR"),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id),
    costCenterId: uuid("cost_center_id").references(() => costCenters.id),
    notes: text("notes"),
    categoryId: uuid("category_id").references(() => categories.id),
    terminatedAt: timestamp("terminated_at", { withTimezone: true }),
    terminationReason: text("termination_reason"),
    lastAlertedForDeadline: date("last_alerted_for_deadline", { mode: "string" }),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("contracts_supplier_idx").on(t.supplierId),
    index("contracts_owner_idx").on(t.ownerUserId),
    index("contracts_category_idx").on(t.categoryId),
    index("contracts_status_end_idx").on(t.status, t.endDate),
    check("contracts_end_after_start", sql`${t.endDate} IS NULL OR ${t.endDate} >= ${t.startDate}`),
    check("contracts_value_nonneg", sql`${t.totalValueMinor} IS NULL OR ${t.totalValueMinor} >= 0`),
    check("contracts_notice_nonneg", sql`${t.noticePeriodDays} IS NULL OR ${t.noticePeriodDays} >= 0`),
    check("contracts_renewal_term_pos", sql`${t.renewalTermMonths} IS NULL OR ${t.renewalTermMonths} > 0`),
    check(
      "contracts_auto_renew_terms",
      sql`NOT ${t.autoRenew} OR (${t.renewalTermMonths} IS NOT NULL AND ${t.endDate} IS NOT NULL)`,
    ),
  ],
);
