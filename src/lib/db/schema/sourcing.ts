import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  check,
  index,
  date,
  foreignKey,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { apiTokens, categories, costCenters, requisitions, suppliers, users } from "../schema";

export const rfqStatus = pgEnum("rfq_status", ["DRAFT", "SENT", "CLOSED", "AWARDED", "CANCELLED"]);
export const quoteStatus = pgEnum("quote_status", ["RECEIVED", "WITHDRAWN"]);

export const rfqs = pgTable(
  "rfqs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    number: text("number").notNull().unique(),
    title: text("title").notNull(),
    description: text("description"),
    currency: text("currency").notNull().default("EUR"),
    dueDate: date("due_date"),
    status: rfqStatus("status").notNull().default("DRAFT"),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    costCenterId: uuid("cost_center_id").references(() => costCenters.id),
    awardedQuoteId: uuid("awarded_quote_id").references((): AnyPgColumn => quotes.id),
    requisitionId: uuid("requisition_id").references(() => requisitions.id),
    categoryId: uuid("category_id").references(() => categories.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("rfqs_category_idx").on(t.categoryId),
    uniqueIndex("rfqs_requisition_uq").on(t.requisitionId).where(sql`${t.requisitionId} IS NOT NULL`),
    check(
      "rfqs_awarded_complete",
      sql`${t.status} <> 'AWARDED' OR (${t.awardedQuoteId} IS NOT NULL AND ${t.requisitionId} IS NOT NULL)`,
    ),
  ],
);

export const rfqLines = pgTable(
  "rfq_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    rfqId: uuid("rfq_id")
      .notNull()
      .references(() => rfqs.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    description: text("description").notNull(),
    quantity: integer("quantity").notNull(),
    unit: text("unit"),
  },
  (t) => [uniqueIndex("rfq_lines_position_uq").on(t.rfqId, t.position)],
);

export const rfqSuppliers = pgTable(
  "rfq_suppliers",
  {
    rfqId: uuid("rfq_id")
      .notNull()
      .references(() => rfqs.id, { onDelete: "cascade" }),
    supplierId: uuid("supplier_id")
      .notNull()
      .references(() => suppliers.id),
    invitedAt: timestamp("invited_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("rfq_suppliers_uq").on(t.rfqId, t.supplierId), index("rfq_suppliers_supplier_idx").on(t.supplierId)],
);

export const quotes = pgTable(
  "quotes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    rfqId: uuid("rfq_id")
      .notNull()
      .references(() => rfqs.id, { onDelete: "cascade" }),
    supplierId: uuid("supplier_id")
      .notNull()
      .references(() => suppliers.id),
    status: quoteStatus("status").notNull().default("RECEIVED"),
    validUntil: date("valid_until"),
    leadTimeDays: integer("lead_time_days"),
    notes: text("notes"),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    enteredBy: uuid("entered_by")
      .notNull()
      .references(() => users.id),
    /** Set in the same statement as the write when a token entered the quote; null means a person did (or unknown). */
    enteredByTokenId: uuid("entered_by_token_id").references(() => apiTokens.id, { onDelete: "set null" }),
  },
  (t) => [
    uniqueIndex("quotes_rfq_supplier_uq").on(t.rfqId, t.supplierId),
    foreignKey({ columns: [t.rfqId, t.supplierId], foreignColumns: [rfqSuppliers.rfqId, rfqSuppliers.supplierId] }),
  ],
);

export const quoteLines = pgTable(
  "quote_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    quoteId: uuid("quote_id")
      .notNull()
      .references(() => quotes.id, { onDelete: "cascade" }),
    rfqLineId: uuid("rfq_line_id")
      .notNull()
      .references(() => rfqLines.id, { onDelete: "cascade" }),
    unitPriceMinor: integer("unit_price_minor").notNull(),
  },
  (t) => [uniqueIndex("quote_lines_quote_line_uq").on(t.quoteId, t.rfqLineId)],
);
