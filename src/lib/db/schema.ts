import { sql } from "drizzle-orm";
import { type AnyPgColumn, bigint, boolean, check, date, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

import { categories } from "./schema/categories";

export * from "./schema/categories";

export const userRole = pgEnum("user_role", [
  "REQUESTER",
  "MANAGER",
  "FINANCE",
  "ADMIN",
]);

export const requisitionStatus = pgEnum("requisition_status", [
  "DRAFT",
  "SUBMITTED",
  "APPROVED",
  "REJECTED",
  "ORDERED",
  "CANCELLED",
]);

export const poStatus = pgEnum("po_status", ["OPEN", "CLOSED", "CANCELLED"]);

export const poLineKind = pgEnum("po_line_kind", ["GOODS", "SERVICE"]);

export const invoiceStatus = pgEnum("invoice_status", [
  "PENDING",
  "MATCHED",
  "EXCEPTION",
  "APPROVED",
  "REJECTED",
  "VOIDED",
]);

export const invoicePaymentStatus = pgEnum("invoice_payment_status", ["UNPAID", "PAID", "SCHEDULED"]);

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  role: userRole("role").notNull().default("REQUESTER"),
  passwordHash: text("password_hash"),
  deactivatedAt: timestamp("deactivated_at", { withTimezone: true }),
});

export const suppliers = pgTable("suppliers", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  email: text("email"),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
}, (t) => [
  uniqueIndex("suppliers_active_name_uq").on(sql`lower(${t.name})`).where(sql`${t.archivedAt} IS NULL`),
]);

export const costCenters = pgTable("cost_centers", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
}, (t) => [
  uniqueIndex("cost_centers_active_name_uq").on(sql`lower(${t.name})`).where(sql`${t.archivedAt} IS NULL`),
]);

export const approvalRules = pgTable("approval_rules", {
  id: uuid("id").primaryKey().defaultRandom(),
  sequence: integer("sequence").notNull(),
  minMinor: integer("min_minor").notNull(),
  maxMinor: integer("max_minor"),
  approverRole: text("approver_role").notNull(),
  currency: text("currency").notNull().default("EUR"),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
});

export const budgets = pgTable(
  "budgets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    costCenterId: uuid("cost_center_id")
      .notNull()
      .references(() => costCenters.id),
    yearMonth: text("year_month").notNull(),
    budgetedMinor: integer("budgeted_minor").notNull(),
    currency: text("currency").notNull().default("EUR"),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("budget_cc_month_uq").on(t.costCenterId, t.yearMonth)],
);

export const budgetReservations = pgTable("budget_reservations", {
  id: uuid("id").primaryKey().defaultRandom(),
  budgetId: uuid("budget_id")
    .notNull()
    .references(() => budgets.id),
  purchaseOrderId: uuid("purchase_order_id"),
  /** Set when the last approval step of an invoice without a purchase order consumed the budget. */
  invoiceId: uuid("invoice_id").references(() => invoices.id),
  amountMinor: integer("amount_minor").notNull(),
});

export const requisitions = pgTable(
  "requisitions",
  {
  id: uuid("id").primaryKey().defaultRandom(),
  requesterId: uuid("requester_id")
    .notNull()
    .references(() => users.id),
  supplierId: uuid("supplier_id")
    .notNull()
    .references(() => suppliers.id),
  costCenterId: uuid("cost_center_id")
    .notNull()
    .references(() => costCenters.id),
  status: requisitionStatus("status").notNull().default("DRAFT"),
  currency: text("currency").notNull().default("EUR"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  autoApprovedTokenId: uuid("auto_approved_token_id").references(() => apiTokens.id),
  autoApprovedTotalMinor: integer("auto_approved_total_minor"),
  autoApprovedAt: timestamp("auto_approved_at", { withTimezone: true }),
  /** Caller-supplied reference (an agent's request_id), so a draft can be found after a lost response. */
  clientReference: text("client_reference"),
  },
  (t) => [
    index("requisitions_auto_approved_idx").on(t.autoApprovedTokenId, t.autoApprovedAt),
    index("requisition_client_reference_idx")
      .on(t.clientReference)
      .where(sql`${t.clientReference} IS NOT NULL`),
  ],
);

export const requisitionLines = pgTable("requisition_lines", {
  id: uuid("id").primaryKey().defaultRandom(),
  requisitionId: uuid("requisition_id")
    .notNull()
    .references(() => requisitions.id, { onDelete: "cascade" }),
  description: text("description").notNull(),
  quantity: integer("quantity").notNull(),
  unitPriceMinor: integer("unit_price_minor").notNull(),
  kind: poLineKind("kind").notNull().default("GOODS"),
  categoryId: uuid("category_id").references(() => categories.id),
});

export const approvals = pgTable("approvals", {
  id: uuid("id").primaryKey().defaultRandom(),
  requisitionId: uuid("requisition_id")
    .notNull()
    .references(() => requisitions.id, { onDelete: "cascade" }),
  ruleId: uuid("rule_id").references(() => approvalRules.id),
  approverRole: text("approver_role").notNull(),
  sequence: integer("sequence").notNull(),
  decidedByUserId: uuid("decided_by_user_id").references(() => users.id),
  decision: text("decision"),
  comment: text("comment"),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  supersededAt: timestamp("superseded_at", { withTimezone: true }),
});

export const purchaseOrders = pgTable(
  "purchase_orders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    requisitionId: uuid("requisition_id").references(() => requisitions.id),
    supplierId: uuid("supplier_id")
      .notNull()
      .references(() => suppliers.id),
    costCenterId: uuid("cost_center_id")
      .notNull()
      .references(() => costCenters.id),
    status: poStatus("status").notNull().default("OPEN"),
    currency: text("currency").notNull().default("EUR"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("purchase_order_requisition_uq")
      .on(t.requisitionId)
      .where(sql`${t.requisitionId} IS NOT NULL AND ${t.status} <> 'CANCELLED'`),
  ],
);

export const poLines = pgTable("po_lines", {
  id: uuid("id").primaryKey().defaultRandom(),
  purchaseOrderId: uuid("purchase_order_id")
    .notNull()
    .references(() => purchaseOrders.id, { onDelete: "cascade" }),
  description: text("description").notNull(),
  quantityOrdered: integer("quantity_ordered").notNull(),
  unitPriceMinor: integer("unit_price_minor").notNull(),
  kind: poLineKind("kind").notNull().default("GOODS"),
  categoryId: uuid("category_id").references(() => categories.id),
});

export const receipts = pgTable("receipts", {
  id: uuid("id").primaryKey().defaultRandom(),
  purchaseOrderId: uuid("purchase_order_id")
    .notNull()
    .references(() => purchaseOrders.id, { onDelete: "cascade" }),
  receivedByUserId: uuid("received_by_user_id").references(() => users.id),
  receivedAt: timestamp("received_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const receiptLines = pgTable("receipt_lines", {
  id: uuid("id").primaryKey().defaultRandom(),
  receiptId: uuid("receipt_id")
    .notNull()
    .references(() => receipts.id, { onDelete: "cascade" }),
  poLineId: uuid("po_line_id")
    .notNull()
    .references(() => poLines.id),
  quantityReceived: integer("quantity_received").notNull(),
});

export const invoiceKind = pgEnum("invoice_kind", ["INVOICE", "CREDIT_NOTE"]);

export const invoices = pgTable(
  "invoices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: invoiceKind("kind").notNull().default("INVOICE"),
    /** Set exactly on a credit note: the invoice it reduces. Amounts stay positive; the kind carries the sign. */
    creditedInvoiceId: uuid("credited_invoice_id").references((): AnyPgColumn => invoices.id),
    supplierId: uuid("supplier_id")
      .notNull()
      .references(() => suppliers.id),
    /** null: an invoice without a purchase order. */
    purchaseOrderId: uuid("purchase_order_id").references(() => purchaseOrders.id),
    currency: text("currency").notNull(),
    number: text("number").notNull(),
    status: invoiceStatus("status").notNull().default("PENDING"),
    exceptions: jsonb("exceptions").$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
    /** Tax total as printed on the supplier invoice. null: not stated. */
    statedTaxMinor: integer("stated_tax_minor"),
    /** Dates are ISO calendar dates, not timestamps. All null until someone sets them. */
    issueDate: date("issue_date", { mode: "string" }),
    dueDate: date("due_date", { mode: "string" }),
    paymentTermsDays: integer("payment_terms_days"),
    /** A second column beside status: status is the matching state machine. Overdue is derived, never stored. */
    paymentStatus: invoicePaymentStatus("payment_status").notNull().default("UNPAID"),
    paidOn: date("paid_on", { mode: "string" }),
    /** Who entered it and who approved it. null on rows from before 0029 that have no audit row. */
    createdByUserId: uuid("created_by_user_id").references(() => users.id),
    approvedByUserId: uuid("approved_by_user_id").references(() => users.id),
    /** REJECTED and VOIDED are final. The three closed columns are set together, exactly in those states. */
    closedByUserId: uuid("closed_by_user_id").references(() => users.id),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    closeReason: text("close_reason"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    /** Open documents only: the number of a rejected or voided one is free again. */
    uniqueIndex("invoice_supplier_number_uq").on(t.supplierId, t.number).where(sql`${t.closedAt} IS NULL`),
    check(
      "invoices_closed_check",
      sql`(${t.status}::text IN ('REJECTED', 'VOIDED')) = (${t.closedAt} IS NOT NULL) AND (${t.closedAt} IS NULL) = (${t.closedByUserId} IS NULL) AND (${t.closedAt} IS NULL) = (${t.closeReason} IS NULL)`,
    ),
    check("invoices_stated_tax_minor_check", sql`${t.statedTaxMinor} >= 0`),
    check("invoices_payment_terms_days_check", sql`${t.paymentTermsDays} >= 0 AND ${t.paymentTermsDays} <= 365`),
    check("invoices_paid_on_check", sql`(${t.paymentStatus} = 'PAID') = (${t.paidOn} IS NOT NULL)`),
    check("invoices_credit_reference_check", sql`(${t.kind} = 'CREDIT_NOTE') = (${t.creditedInvoiceId} IS NOT NULL)`),
    check("invoices_credit_note_unpaid_check", sql`${t.kind} = 'INVOICE' OR ${t.paymentStatus} = 'UNPAID'`),
    index("invoices_credited_invoice_idx").on(t.creditedInvoiceId).where(sql`${t.creditedInvoiceId} IS NOT NULL`),
  ],
);

export const invoiceLines = pgTable(
  "invoice_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    invoiceId: uuid("invoice_id")
      .notNull()
      .references(() => invoices.id, { onDelete: "cascade" }),
    poLineId: uuid("po_line_id").references(() => poLines.id),
    description: text("description"),
    /** Only on invoices without a purchase order; with one, the order carries the cost center. */
    costCenterId: uuid("cost_center_id").references(() => costCenters.id),
    quantity: integer("quantity").notNull(),
    unitPriceMinor: integer("unit_price_minor").notNull(),
    /** Authoritative billed amount for SERVICE lines. */
    amountMinor: integer("amount_minor"),
    /** Tax rate in basis points (1900 is 19 percent). null: unknown, which is not 0. */
    taxRateBps: integer("tax_rate_bps"),
    /** EN 16931 VAT category code of the line; null: not stated. */
    taxCategory: text("tax_category"),
  },
  (t) => [
    check("invoice_lines_tax_rate_bps_check", sql`${t.taxRateBps} >= 0 AND ${t.taxRateBps} <= 10000`),
    check(
      "invoice_lines_tax_category_check",
      sql`${t.taxCategory} IS NULL OR ${t.taxCategory} IN ('S', 'Z', 'E', 'AE', 'K', 'G', 'O', 'L', 'M', 'B')`,
    ),
  ],
);

/** Approval steps of an invoice without a purchase order; an order invoice is approved in one step. */
export const invoiceApprovals = pgTable("invoice_approvals", {
  id: uuid("id").primaryKey().defaultRandom(),
  invoiceId: uuid("invoice_id")
    .notNull()
    .references(() => invoices.id, { onDelete: "cascade" }),
  ruleId: uuid("rule_id").references(() => approvalRules.id),
  approverRole: text("approver_role").notNull(),
  sequence: integer("sequence").notNull(),
  decidedByUserId: uuid("decided_by_user_id").references(() => users.id),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
});

export const apiTokens = pgTable("api_tokens", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdBy: uuid("created_by").references(() => users.id),
  scopes: text("scopes").array().notNull().default(sql`'{}'`),
  kind: text("kind").$type<"user" | "agent">().notNull().default("user"),
  agentLabel: text("agent_label"),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  autoApproveLimitMinor: integer("auto_approve_limit_minor"),
  autoApproveDailyLimitMinor: integer("auto_approve_daily_limit_minor"),
  autoApproveCurrency: text("auto_approve_currency"),
});

/** One counter row per refused agent call shape and UTC day. Closed values only, so a caller cannot grow it at will. */
export const agentRefusals = pgTable(
  "agent_refusals",
  {
    tokenId: uuid("token_id")
      .notNull()
      .references(() => apiTokens.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    method: text("method").notNull(),
    route: text("route").notNull(),
    status: integer("status").notNull(),
    code: text("code").notNull(),
    count: integer("count").notNull().default(1),
    firstAt: timestamp("first_at", { withTimezone: true }).notNull().defaultNow(),
    lastAt: timestamp("last_at", { withTimezone: true }).notNull().defaultNow(),
    lastEntityId: uuid("last_entity_id"),
  },
  (t) => [primaryKey({ columns: [t.tokenId, t.day, t.method, t.route, t.status, t.code] })],
);

export const idempotencyKeys = pgTable(
  "idempotency_keys",
  {
    tokenId: uuid("token_id")
      .notNull()
      .references(() => apiTokens.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    requestHash: text("request_hash").notNull(),
    statusCode: integer("status_code"),
    response: jsonb("response").$type<unknown>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tokenId, t.key], name: "idempotency_keys_pk" }),
    index("idempotency_keys_created_at_idx").on(t.createdAt),
  ],
);

export const sessions = pgTable("sessions", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  userAgent: text("user_agent"),
}, (t) => [index("sessions_expires_at_idx").on(t.expiresAt)]);

export const orderCadence = pgEnum("order_cadence", [
  "MONTHLY",
  "QUARTERLY",
  "YEARLY",
]);

export const orderTemplates = pgTable("order_templates", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  requesterId: uuid("requester_id")
    .notNull()
    .references(() => users.id),
  supplierId: uuid("supplier_id")
    .notNull()
    .references(() => suppliers.id),
  costCenterId: uuid("cost_center_id")
    .notNull()
    .references(() => costCenters.id),
  cadence: orderCadence("cadence").notNull().default("MONTHLY"),
  nextRunDate: text("next_run_date").notNull(),
  active: boolean("active").notNull().default(true),
});

export const orderTemplateLines = pgTable("order_template_lines", {
  id: uuid("id").primaryKey().defaultRandom(),
  templateId: uuid("template_id")
    .notNull()
    .references(() => orderTemplates.id, { onDelete: "cascade" }),
  description: text("description").notNull(),
  quantity: integer("quantity").notNull(),
  unitPriceMinor: integer("unit_price_minor").notNull(),
  kind: poLineKind("kind").notNull().default("GOODS"),
  categoryId: uuid("category_id").references(() => categories.id),
});

export const integrationConnectionStatus = pgEnum("integration_connection_status", [
  "ACTIVE",
  "EXPIRED",
  "REVOKED",
  "ERROR",
]);

export const integrationsConnections = pgTable("integrations_connections", {
  id: uuid("id").primaryKey().defaultRandom(),
  provider: text("provider").notNull(),
  realmId: text("realm_id").notNull(),
  accessTokenEnc: text("access_token_enc").notNull(),
  refreshTokenEnc: text("refresh_token_enc").notNull(),
  accessExpiresAt: timestamp("access_expires_at", { withTimezone: true }).notNull(),
  refreshExpiresAt: timestamp("refresh_expires_at", { withTimezone: true }).notNull(),
  status: integrationConnectionStatus("status").notNull().default("ACTIVE"),
  lastError: text("last_error"),
  connectedByUserId: uuid("connected_by_user_id").references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const qboSyncMap = pgTable(
  "qbo_sync_map",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // null for VENDOR rows: a vendor is cached per supplier, not per event
    eventId: uuid("event_id").references(() => integrationEvents.id),
    entityType: text("entity_type").notNull(),
    localEntityId: uuid("local_entity_id").notNull(),
    qboEntityId: text("qbo_entity_id").notNull(),
    syncedAt: timestamp("synced_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("qbo_sync_map_vendor_uq")
      .on(t.localEntityId)
      .where(sql`${t.entityType} = 'VENDOR'`),
  ],
);

export const attachmentEntityType = pgEnum("attachment_entity_type", [
  "requisition",
  "purchase_order",
  "invoice",
  "contract",
]);

export const attachments = pgTable("attachments", {
  id: uuid("id").primaryKey().defaultRandom(),
  entityType: attachmentEntityType("entity_type").notNull(),
  entityId: uuid("entity_id").notNull(),
  filename: text("filename").notNull(),
  mimeType: text("mime_type").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  storageKey: text("storage_key").notNull(),
  uploadedByUserId: uuid("uploaded_by_user_id").references(() => users.id),
  /** Result of the e-invoice rule check of this file; null: not checked. */
  einvoiceCheck: jsonb("einvoice_check").$type<Record<string, unknown>>(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const auditEvents = pgTable("audit_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  entityType: text("entity_type").notNull(),
  entityId: uuid("entity_id").notNull(),
  action: text("action").notNull(),
  actorUserId: uuid("actor_user_id").references(() => users.id),
  payload: jsonb("payload").$type<Record<string, unknown>>(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
}, (t) => [index("audit_events_created_idx").on(t.createdAt.desc(), t.id.desc())]);

export const integrationEventStatus = pgEnum("integration_event_status", [
  "PENDING",
  "DELIVERED",
  "FAILED",
]);

export const integrationEvents = pgTable("integration_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  eventType: text("event_type").notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
  status: integrationEventStatus("status").notNull().default("PENDING"),
  attempts: integer("attempts").notNull().default(0),
  lastError: text("last_error"),
  deliveredConnectors: jsonb("delivered_connectors").$type<string[]>().notNull().default([]),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  deliveredAt: timestamp("delivered_at", { withTimezone: true }),
});

export const llmUsage = pgTable("llm_usage", {
  id: uuid("id").primaryKey().defaultRandom(),
  purpose: text("purpose").notNull(),
  model: text("model").notNull(),
  inputTokens: integer("input_tokens").notNull(),
  outputTokens: integer("output_tokens").notNull(),
  durationMs: integer("duration_ms").notNull(),
  actorUserId: uuid("actor_user_id").references(() => users.id),
  error: text("error"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export * from "./schema/sourcing";
export * from "./schema/contracts";
export * from "./schema/auth-tokens";

export const supplierBankDetails = pgTable("supplier_bank_details", {
  supplierId: uuid("supplier_id").primaryKey().references(() => suppliers.id),
  /** Plain text by decision; only maskIban output may reach a log or an audit payload. */
  iban: text("iban").notNull(),
  changedByUserId: uuid("changed_by_user_id").notNull().references(() => users.id),
  changedAt: timestamp("changed_at", { withTimezone: true }).notNull().defaultNow(),
  confirmedByUserId: uuid("confirmed_by_user_id").references(() => users.id),
  confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
}, (t) => [
  check("supplier_bank_details_iban_shape", sql`${t.iban} ~ '^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$'`),
  check("supplier_bank_details_confirmation_pair", sql`(${t.confirmedByUserId} IS NULL) = (${t.confirmedAt} IS NULL)`),
  check("supplier_bank_details_second_person", sql`${t.confirmedByUserId} <> ${t.changedByUserId}`),
]);

export const paymentFiles = pgTable("payment_files", {
  id: uuid("id").primaryKey(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  createdByUserId: uuid("created_by_user_id").notNull().references(() => users.id),
  executionDate: date("execution_date").notNull(),
  currency: text("currency").notNull(),
  totalMinor: bigint("total_minor", { mode: "number" }).notNull(),
  itemCount: integer("item_count").notNull(),
  storageKey: text("storage_key").notNull(),
  sha256: text("sha256").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  cancelledByUserId: uuid("cancelled_by_user_id").references(() => users.id),
  /** Marked as sent to the bank. Set once, never cleared; a sent file cannot be cancelled. */
  sentAt: timestamp("sent_at", { withTimezone: true }),
  sentByUserId: uuid("sent_by_user_id").references(() => users.id),
}, (t) => [
  check("payment_files_total_positive", sql`${t.totalMinor} > 0`),
  check("payment_files_count_positive", sql`${t.itemCount} > 0`),
  check("payment_files_sent_pair", sql`(${t.sentAt} IS NULL) = (${t.sentByUserId} IS NULL)`),
  check("payment_files_cancelled_pair", sql`(${t.cancelledAt} IS NULL) = (${t.cancelledByUserId} IS NULL)`),
  check("payment_files_sent_not_cancelled", sql`${t.sentAt} IS NULL OR ${t.cancelledAt} IS NULL`),
]);

export const paymentFileItems = pgTable("payment_file_items", {
  id: uuid("id").primaryKey(),
  paymentFileId: uuid("payment_file_id").notNull().references(() => paymentFiles.id),
  invoiceId: uuid("invoice_id").notNull().references(() => invoices.id),
  amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
  ibanLast4: text("iban_last4").notNull(),
  releasedAt: timestamp("released_at", { withTimezone: true }),
  releasedByUserId: uuid("released_by_user_id").references(() => users.id),
  releaseReason: text("release_reason"),
}, (t) => [
  check("payment_file_items_amount_positive", sql`${t.amountMinor} > 0`),
  uniqueIndex("payment_file_items_live_invoice_uq").on(t.invoiceId).where(sql`${t.releasedAt} IS NULL`),
  index("payment_file_items_file_idx").on(t.paymentFileId),
]);

/** The rule set an install owns. One row is active (`is_active` true); a turned-off or replaced row keeps `is_active` NULL.
 *  Postgres allows many NULLs and one true in a unique index, so the database refuses a second active set. */
export const invoiceRuleSets = pgTable("invoice_rule_sets", {
  id: uuid("id").primaryKey().defaultRandom(),
  templateKey: text("template_key").notNull(),
  templateVersion: integer("template_version").notNull(),
  templateAsOf: date("template_as_of").notNull(),
  rules: jsonb("rules").notNull(),
  version: integer("version").notNull().default(1),
  appliedByUserId: uuid("applied_by_user_id").references(() => users.id),
  appliedAt: timestamp("applied_at", { withTimezone: true }).notNull().defaultNow(),
  isActive: boolean("is_active"),
  deactivatedAt: timestamp("deactivated_at", { withTimezone: true }),
  deactivatedByUserId: uuid("deactivated_by_user_id").references(() => users.id),
}, (t) => [
  check("invoice_rule_sets_template_key", sql`${t.templateKey} IN ('eu', 'uk', 'us')`),
  check("invoice_rule_sets_active_true_or_null", sql`${t.isActive} IS NULL OR ${t.isActive} = true`),
  check("invoice_rule_sets_deactivation", sql`(${t.isActive} IS NULL) = (${t.deactivatedAt} IS NOT NULL) AND (${t.deactivatedAt} IS NULL) = (${t.deactivatedByUserId} IS NULL)`),
  uniqueIndex("invoice_rule_sets_one_active").on(t.isActive),
]);
