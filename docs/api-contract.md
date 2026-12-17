# HexProcure: API Contract v1

Base: `/api/v1`. JSON in/out. Auth: session cookie (single-tenant, email + password login) or `Authorization: Bearer hxp_...` machine token (ADMIN-managed). A missing, invalid, revoked or expired credential returns 403, not 401.
Errors: `{ "error": { "code": string, "message": string, "details"?: object } }` with these statuses:
400 `VALIDATION`, 402 `LICENSE_REQUIRED`, 403 `FORBIDDEN` (also unauthenticated), 404 `NOT_FOUND`, 409 `INVALID_STATE` (state conflicts, also an unparseable JSON body), 422 `BUDGET_EXCEEDED`, 429 `RATE_LIMITED`, 501 `NOT_CONFIGURED`, 503 `LLM_UNAVAILABLE`, 500 `INTERNAL`.

List routes take `limit` (1 to 100, default 50) and `offset` (default 0) and answer `{ <resource>: [...], limit, offset }`, newest first. A bad filter value gives 400 `VALIDATION`, a malformed or unknown `:id` gives 400 or 404. Reads are open to any authenticated role or bearer token, like the matching UI pages.

## Resources

### Auth and sessions
- `POST /auth/register` - body `{ name, email, password }`. Creates a REQUESTER. 403 when self-registration is disabled (`ALLOW_SELF_REGISTRATION`; in production it must be `true`).
- `POST /auth/login` - body `{ email, password }`. Sets the session cookie. Rate limited per IP and per account.
- `POST /auth/logout` - revokes the session behind the current cookie (`sessions.revoked_at`) and clears the cookie. Always 200, also without a session.
- `GET /auth/tokens` - ADMIN only. Lists the caller's API tokens and every agent token, with kind, label, scopes and auto-approve limits.
- `POST /auth/tokens` - ADMIN only. Body `{ name, scopes }`: `scopes` is required for every new token (400 without it). `legacy:full` (the owner's whole role) exists only on tokens that predate migration 0014 and is never accepted as input. Add `kind: "agent"`, `agentLabel` (max 80 characters), optional `expiresAt` (future ISO timestamp; agent tokens default to 90 days, an expired token stops resolving), optional `autoApprove: { limitMinor, dailyLimitMinor, currency }` (the API takes integer minor units: 50000 EUR cents is 500.00 EUR; the admin form takes major units, "500.00", and converts exactly) and optional `ownerUserId` (the user whose role bounds the token; default the caller) for an agent token. `ownerUserId` is refused (400) on any other kind, an unknown owner is 404, and limits need an owner who may create purchase orders (MANAGER, FINANCE, ADMIN). Only named fields are read from the body. The minting ADMIN is stored in `api_tokens.created_by` and audited as `API_TOKEN_CREATED` (owner, kind, label, scopes, limits). Unknown scopes, limits on a non-agent token, `legacy:full` as input, non-positive or non-integer limits, limits above 2147483647, a daily limit below the per-order limit and an unsupported currency all give 400. Returns the token once (stored as a SHA-256 hash).
- `GET /auth/tokens/me` - token requests only (403 for a session). Any valid token may call it whatever its scopes. Returns only the caller's own metadata, never the hash: `{ kind, label, scopes, ownerRole, expiresAt, autoApprove: null | { limitMinor, dailyLimitMinor, currency, spentLast24hMinor, remainingTodayMinor } }`.
- `DELETE /auth/tokens/:id` - ADMIN only. Revokes the token.
- `GET /users` - signed-in ADMIN session only. Answers `{ users: [{ id, name, email, role, deactivatedAt }] }`, never a password hash.
- `POST /users` - signed-in ADMIN session only. Body `{ name, email, role, password? }`, the email is lowercased and must be unused (409). With a `password` (same rules as self-registration, 8 characters or more) the user can log in at once; without one the user is created as invited and sets a password through an invitation link (`POST /users/:id/invitation`). 201 with the user. Audited as `USER_CREATED` (email and role, never the password).
- `PATCH /users/:id` - signed-in ADMIN session only. Body with any of `name`, `role`, `active` (`false` deactivates, `true` reactivates). An admin cannot change their own role or deactivate themselves, and the last active ADMIN cannot be demoted or deactivated (409; the check holds a row lock on the active ADMIN rows, so concurrent requests cannot both pass). A role change or a deactivation revokes the user's sessions in the same transaction. Audited as `USER_ROLE_CHANGED` (from, to), `USER_DEACTIVATED` and `USER_REACTIVATED`. These three routes refuse every Bearer token, including a legacy full-scope token owned by an ADMIN (403).
- A deactivated user (`users.deactivated_at` set) cannot log in (same 403 "Invalid credentials" as a wrong password), an existing session of theirs is rejected on pages and API alike, and API tokens they own stop resolving (403). Reactivation restores token access; sessions stay revoked and the user signs in again.
- `POST /auth/password-reset` - public. Body `{ email }`. Always answers 200 with the same body, whether or not the email exists. When `SMTP_URL` and `APP_BASE_URL` are set it mails a link to `/reset-password#token=...` (valid 60 minutes, one use); a new token voids the older unused one. At most 3 reset mails per user per rolling hour. Without mail or `APP_BASE_URL` no token is created. Shares the per-client `auth` limit with login (10 per minute).
- `POST /auth/password-reset/confirm` - public. Body `{ token, password }` (password 8 to 200 characters). Sets the password and revokes every live session of the user; API tokens stay. Audited as `PASSWORD_RESET_COMPLETED` (never the token).
- `POST /auth/invitations/accept` - public. Body `{ token, password }`. Valid 7 days, one use. Sets the password of the invited user. Audited as `INVITATION_ACCEPTED`.
- `POST /users/:id/invitation` - signed-in ADMIN session only. Mails an invitation link to `/accept-invite#token=...`. Refusals: 404 unknown user; 409 `Mail is not configured` without `SMTP_URL` or `APP_BASE_URL`; 409 `User already has a password`; 409 `User is deactivated`; 409 `Invitation mail could not be sent` (the new token is voided). Audited as `USER_INVITED`.
- `POST /users/:id/sessions/revoke` - ADMIN only (403 otherwise; 400 on a malformed id, 404 for an unknown user). Revokes every live session of that user, writes an `audit_events` row with action `SESSIONS_REVOKED`. Response: `{ ok: true, revoked: <count> }`.

### Agent tokens, scopes and auto-approval
A token request needs the scope for its resource and method (`GET /meta/entities?type=` also needs the read scope of the listed type: `requisitions:read`, `purchase-orders:read`, `invoices:read` or `contracts:read`), checked once in `getActor`. The effective permission is the owner's role AND the token's scopes: a scope never grants what the role forbids. Session requests are not scoped. A token request never falls back to a cookie. Any `Authorization` header (scheme compared case-insensitively) makes the request a token request that never uses the cookie: a malformed header gives 401 `UNAUTHENTICATED`, an unknown, revoked or expired `hxp_` token gives 403. A missing scope gives 403 `FORBIDDEN` naming it. Every route and method is listed explicitly in `src/domain/scopes.ts` (`ROUTE_SCOPES`); anything unlisted is denied, and a test walks `src/app/api/v1` and fails when a route has no entry. Human sign-offs and governance are closed to every scoped token: approval decisions, invoice approval, PO cancellation, budgets, approval rules, auth, users, licence, integrations, attachments, order templates. The only way an agent order is approved without a human is the auto-approve path inside submit. `sourcing:*`, `contracts:*` and `categories:*` map to no route yet; the lanes that add those routes must add entries. Tokens created before scopes carry `legacy:full` and behave exactly as before.

Segregation of duties: a token with auto-approve limits cannot also hold `receipts:write`, `invoices:write` or `master-data:write` (400 at creation, and a DB check), so an agent cannot order, receive, invoice and match its own purchase. A token request to `POST /purchase-orders/:id/send` cannot pass `to`; the PO goes to the supplier's stored address.

| Scope | Covers |
|---|---|
| `requisitions:read` / `requisitions:write` | `/requisitions*` (not `/order`); read also covers `GET /cost-centers` and `GET /meta/*` |
| `purchase-orders:read` / `purchase-orders:write` | `/purchase-orders*` and `POST /requisitions/:id/order`; write also lets auto-approval order |
| `receipts:write` | `POST /purchase-orders/:id/receipts` |
| `invoices:read` / `invoices:write` | `/invoices*` except `/invoices/:id/approve` (closed to scoped tokens; a `legacy:full` token still passes, see Known gaps), and `PATCH /invoices/:id` and `/invoices/:id/payment`, which no token can call |
| `suppliers:read` | `GET /suppliers*` |
| `analytics:read` | `GET /analytics/*` |
| `sourcing:read` / `sourcing:write` / `sourcing:send`, `contracts:read` / `contracts:write`, `categories:read` / `categories:write` | `/sourcing*`, `/contracts*` (read, create, edit and delete drafts; `activate`, `renew` and `terminate` are human sign-offs no token can call), `/categories*` |
| `jobs:run` | `POST /integrations/dispatch` and `POST /order-templates/run` only (cron). User tokens owned by an ADMIN only; refused on agent tokens (400 and a DB check) |
| `master-data:write` | writes to `/suppliers*` and `/cost-centers*` (incl. CSV import) |

Auto-approve (agent tokens only; set by an ADMIN; all three limit fields or none). When an agent token submits a requisition, it is approved without a human and ordered when all hold: the requisition currency equals the token currency; total <= per-order limit; total plus the token's auto-approved total of the last 24 hours <= daily limit; the token holds `purchase-orders:write`; the token owner currently holds a role that may create purchase orders (re-checked at submit, since roles change after minting); the budget check a human order faces passes. Then the approval steps are recorded as approved with no deciding user, the PO is created in the same transaction (same locks, budget reservation and uniqueness rules), and the response is `{ status: "ORDERED", autoApproved: true, purchaseOrderId, ... }`. Otherwise the requisition is submitted and follows the normal approval rules, unchanged. The decision runs under a row lock on the token, so concurrent submits cannot pass the daily cap together.

Audit: every write made with a token adds `token: { id, kind, label }` to the `audit_events` payload. Auto-approvals write `REQUISITION_AUTO_APPROVED` with total, currency, limit, daily limit and spent-today.

`Idempotency-Key` (token requests only, max 200 characters): on `POST /requisitions`, `/requisitions/:id/submit`, `/requisitions/:id/order`, `/purchase-orders/:id/receipts`, `/invoices`, `/categories`, `/rfqs`, `/rfqs/:id/quotes`, `/rfqs/:id/send`, `/rfqs/:id/award` and `/contracts`, a retry with the same key from the same token returns the first successful response (header `Idempotent-Replay: true`) instead of acting again. Any other mutating route answers 400 when a token request sends the header. Every key expires after 24 hours. A claim that has not finished is never taken over earlier, so a slow handler cannot run twice; after a crash a retry with the same key gets 409 until the key expires. That 409 has two codes: `IDEMPOTENCY_IN_PROGRESS` (claim younger than 60 seconds, the first request may still be running) and `IDEMPOTENCY_UNCERTAIN` (older: the write may have committed and its response been lost, so check the resource before acting; the server does not record the created resource id on the key). A response that cannot be stored keeps the claim, so a retry gets 409 rather than repeating the write. The same key on a different method, path or body gives 422; a retry while the first is running gives 409. Failed requests are not stored, so a corrected retry with the same key runs.

A session cookie is accepted only while its `sessions` row exists, is not revoked and has not expired; otherwise the request fails with 403.

### Requisitions
- `GET /requisitions?status&costCenterId&reference&limit&offset` - `{ requisitions: [{ id, status, currency, createdAt, supplierId, supplier, costCenterId, costCenter, requesterId, totalMinor }], limit, offset }`.
- `GET /requisitions/:id` - header plus `lines: [{ id, description, kind, quantity, unitPriceMinor, categoryId }]` (`categoryId` is null for an uncategorised line), `approvals: [{ id, sequence, approverRole, decision, comment, decidedAt, decidedBy }]`, `totalMinor` and `purchaseOrderId` (null until ordered).
- `POST /requisitions` - create draft. Body: `{ supplierId, costCenterId, currency?, lines: [{ description, quantity, unitPriceMinor, kind?: "GOODS"|"SERVICE", categoryId? }] }`. `categoryId` is optional per line and must be an active category (400 for an unknown, archived or malformed id). `currency` defaults to EUR; supported: EUR, USD, GBP, CZK, PLN, CHF. Optional `clientReference` (1 to 100 characters, for example an agent's request id) is stored and returned as `clientReference` on list rows; `GET /requisitions?reference=` finds a draft by exact reference after a lost response. Returns 201 `{ id, status }`.
- `GET /requisitions/:id/status` - scope `requisitions:read`. One answer to "what is blocking this": `{ requisitionId, status, currency, totalMinor, nextAction, pendingApproval, budget, purchaseOrder, receipts, invoices }`. `nextAction` is one of `SUBMIT`, `WAIT_FOR_APPROVAL` (a human approver, or finance approving an invoice), `PLACE_ORDER` (approved, no PO yet), `RECEIVE_GOODS`, `WAIT_FOR_INVOICE`, `RESOLVE_INVOICE_EXCEPTION`, `DONE`, `REJECTED`. `pendingApproval` is `{ approverRole, sequence, since }` for the first undecided step (since submission, or since the previous step was decided) and null otherwise. `budget` is the cost center's current-month budget `{ yearMonth, currency, budgetedMinor, reservedMinor, remainingMinor, fitsRequisition }` or null for a session user; a scoped token gets `{ budgetBlocked: boolean }` only, never figures (budgets are closed to scoped tokens). `purchaseOrder` is `{ id, status }` or null, `receipts` is `[{ id, receivedAt, quantityReceived }]`, `invoices` is `[{ id, number, status, exceptionCount }]`. A token sees `purchaseOrder` and `receipts` only with `purchase-orders:read` and `invoices` only with `invoices:read`; otherwise the field is the string `"not_permitted"`. `nextAction` is always computed from the full data and reveals nothing beyond the enum. Like `GET /requisitions/:id`, any authenticated caller may read any requisition. 400 on a malformed id, 404 when unknown.
- `POST /requisitions/:id/submit` - DRAFT to SUBMITTED; resolves the approval chain (domain). 409 if not DRAFT, has no lines, or no approval rules are configured; if no rule matches the amount the call fails with 500 `INTERNAL` ("No approval rule matches this amount").
- `POST /approvals/:id/decide` - body: `{ decision: "approve"|"reject", comment? }`. Allowed for the role named on the approval step, or ADMIN (403 otherwise). 409 if already decided.

### Purchase Orders
- `GET /purchase-orders?status&supplierId&limit&offset` - `{ purchaseOrders: [{ id, status, currency, createdAt, supplierId, supplier, costCenterId, costCenter, requisitionId, totalMinor }], limit, offset }`.
- `GET /purchase-orders/:id` - header plus `lines: [{ id, description, kind, quantityOrdered, unitPriceMinor, quantityReceived, acceptanceCount, quantityInvoiced, amountInvoicedMinor, categoryId }]` and `totalMinor`. Creating a PO copies each line's `categoryId` from its requisition line unchanged, even if the category was archived after approval.
- `POST /requisitions/:id/order` - APPROVED requisition to PO (requisition becomes ORDERED). Any authenticated user. **Budget guard runs here**: 409 `INVALID_STATE` when the cost center has no budget for the month, 422 `BUDGET_EXCEEDED` when exceeded. Reserves budget. Returns 201.
- `GET /purchase-orders/:id/lines` - PO lines: `{ id, description, kind, quantityOrdered, unitPriceMinor, categoryId }`.
- `GET /purchase-orders/:id/pdf?variant=supplier|internal` - deterministic PDF; supplier variant omits cost center & requester. Any other `variant` value gives the internal PDF.
- `POST /purchase-orders/:id/send` - `{ "to": "optional@override" }`; emails the supplier-variant PDF, records `PO_SENT` audit. Re-sending an OPEN PO is allowed and audited; 409 when not OPEN.
- `POST /purchase-orders/:id/cancel` - MANAGER/FINANCE/ADMIN, OPEN only (409 otherwise); releases the reservation and returns the requisition to APPROVED.

### Receipts
- `POST /purchase-orders/:id/receipts` - body: `{ lines: [{ poLineId, quantityReceived }] }` (cumulative <= ordered). Returns 201. 409 unless the PO is OPEN.
  - SERVICE lines (`kind: "SERVICE"`) are acceptance actions instead: `{ poLineId, accepted: true, quantityReceived: 0 }` (`quantityReceived` is required by validation and not used for service lines)
  - PO auto-closes when all GOODS lines are fully received AND all SERVICE lines have >=1 acceptance

### Invoices & Matching
- `GET /invoices?status&limit&offset` - `{ invoices: [{ id, number, status, currency, createdAt, supplierId, supplier, purchaseOrderId, totalMinor, taxMinor, grossMinor, statedTaxMinor, taxDifferenceMinor, issueDate, dueDate, paymentTermsDays, paymentStatus, paidOn, overdue }], limit, offset }`. `currency` is the PO currency. `totalMinor` is net (`amount_minor` counts on SERVICE lines only). `taxMinor`, `grossMinor` and `taxDifferenceMinor` (stated minus computed) are null when any line has an unknown rate. `paymentStatus` is `UNPAID` or `PAID`; `overdue` is derived (APPROVED, UNPAID, due date before today in `HEXPROCURE_TIMEZONE`) and never stored.
- `GET /invoices/:id` - header plus `exceptions` (the stored match exceptions), `lines: [{ id, poLineId, description, kind, quantity, unitPriceMinor, amountMinor, lineTotalMinor, taxRateBps, lineTaxMinor }]`, `totalMinor` and the tax and payment fields of the list. Tax of one line is net x `taxRateBps` / 10000, rounded half away from zero to the minor unit; `taxRateBps` is null when the rate is unknown (never 0).
- `POST /invoices` - body: `{ supplierId, purchaseOrderId, number, statedTaxMinor?, issueDate?, dueDate?, paymentTermsDays?, lines: [{ poLineId?, quantity, unitPriceMinor, amountMinor?, taxRateBps? }] }`. `taxRateBps` is an integer 0 to 10000; `statedTaxMinor` is the tax total printed on the supplier invoice (integer, 0 or more). Dates are ISO `YYYY-MM-DD`. Returns 201 `{ id, status, number }`. Any of `issueDate`, `dueDate` or `paymentTermsDays` is refused with 403 for any actor but a FINANCE or ADMIN session; without them the call is open as before.
- `PATCH /invoices/:id` - FINANCE or ADMIN session only. Body with any of `issueDate`, `dueDate`, `paymentTermsDays` (0 to 365); null clears. The due date defaults to issue date plus terms; an explicit due date wins. Terms are refused on a PAID invoice. Audited as `PAYMENT_TERMS_SET`.
- `POST /invoices/:id/payment` - FINANCE or ADMIN session only. Body `{ paidOn }` (`YYYY-MM-DD`, not in the future, not before the issue date). Only an APPROVED, UNPAID invoice; 409 otherwise. Audited as `PAYMENT_RECORDED`.
- `DELETE /invoices/:id/payment` - FINANCE or ADMIN session only. Undoes the payment. Audited as `PAYMENT_REVERTED`.
  - lines referencing SERVICE PO lines use `amountMinor` as the authoritative billed amount (quantity/price ignored for matching)
- `POST /invoices/:id/match` - runs matching engine. Returns 200 `{ status: "MATCHED"|"EXCEPTION", exceptions: [...] }`; an invoice with exceptions stays `EXCEPTION`.
  - Goods lines: `UNMATCHED_LINE`, `QUANTITY_MISMATCH` (cumulative invoiced > received), `OVER_INVOICED` (cumulative invoiced > ordered), `PRICE_MISMATCH` (outside max(2 %, 0.5 minor units)). Service lines: `OVER_INVOICED_AMOUNT`, `SERVICE_NOT_ACCEPTED`.
- `POST /invoices/:id/approve` - FINANCE/ADMIN only (403 otherwise); only when MATCHED (409 otherwise)
- `POST /invoices/extract` - multipart: `file`, optional `purchaseOrderId` (UUID). OCR draft `{ draft, lines, linesSource: "llm"|"none", warnings?, rawText }`. 501 unless `INTEGRATION_OCR_URL` is set. Line extraction runs only when `ANTHROPIC_API_KEY` is set.

### Sourcing (RFQs)
One currency per RFQ; money is integer minor units. Quotes are entered by a buyer on the supplier's behalf; there is no supplier portal. Role mapping: create and edit-while-DRAFT take any signed-in role (edit: the creator or a buyer); send, close, record or withdraw a quote and award take MANAGER, FINANCE or ADMIN ("buyer", the same roles that may order and send POs); cancel takes a buyer, or the creator while DRAFT.
- `GET /rfqs?status&limit&offset` - `{ rfqs: [{ id, number, title, status, currency, dueDate, createdAt, createdBy, categoryId, supplierCount, quoteCount }], limit, offset }`. `quoteCount` counts RECEIVED quotes.
- `GET /rfqs/:id` - header (with `categoryId`), `createdByName`, `costCenter`, `category` (name), `lines: [{ id, position, description, quantity, unit }]`, `suppliers: [{ supplierId, name, email, archivedAt, invitedAt }]`, `quotes: [{ id, supplierId, supplier, status, validUntil, leadTimeDays, notes, receivedAt, enteredBy, prices: { [rfqLineId]: unitPriceMinor } }]` and `comparison: [{ quoteId, supplierId, status, complete, expired, totalMinor, prices, lowestTotal, lowestLines }]`. `totalMinor` is null for an incomplete quote. Incomplete, withdrawn and expired quotes are listed but never flagged lowest.
- `POST /rfqs` - single-line fields (title, line description, unit) may not contain CR, LF or other control characters (tabs become spaces); body `{ title, description?, currency?, dueDate?, costCenterId?, categoryId?, lines: [{ description, quantity, unit? }], supplierIds: [] }`. 1 to 30 lines, 1 to 20 invited suppliers, all active. Returns 201 `{ id, number, status: "DRAFT" }`; `number` looks like `RFQ-0001`.
- `PATCH /rfqs/:id` - any subset of the create fields; `lines` and `supplierIds` replace the whole set. 409 once the RFQ is no longer DRAFT.
- `POST /rfqs/:id/send` (scope `sourcing:send`, not implied by `sourcing:write`; a token may send 10 RFQs per rolling 24 hours, then 429 `RATE_LIMITED`; the mail of a token send carries a line naming the assistant and the owner) - DRAFT to SENT. Emails each invited supplier at the address stored on the supplier, only if `SMTP_URL` is set. Always succeeds once the state changes: `{ status: "SENT", emailed: [address], notEmailed: [{ supplierId, supplier, reason: "NOT_CONFIGURED" | "NO_EMAIL" | "SEND_FAILED" | "ARCHIVED" }] }`. A supplier archived after the invite is skipped with `ARCHIVED`. If the send went out but its audit row failed, the response also carries `auditWarning: true` and the failure is logged.
- `POST /rfqs/:id/quotes` - body `{ supplierId, validUntil?, leadTimeDays?, notes?, prices: [{ rfqLineId, unitPriceMinor }] }`. Creates or replaces that supplier's quote (a withdrawn quote becomes RECEIVED again). SENT only; the supplier must be invited (400 otherwise); a quote may leave lines unpriced. An API token request may not replace a quote that has expired, nor move its `validUntil` later or clear it (403; a person can). The audit row records the actor, the token, and the old and new `validUntil`; `GET /rfqs/:id` shows `enteredByAgent` (the token label) on quotes last entered by a token. Returns 201 `{ quoteId, complete, totalMinor }`.
- `POST /rfqs/:id/quotes/:quoteId/withdraw` - RECEIVED to WITHDRAWN while the RFQ is SENT or CLOSED.
- `POST /rfqs/:id/close` - SENT to CLOSED (no more quotes).
- `POST /rfqs/:id/cancel` - DRAFT, SENT or CLOSED to CANCELLED.
- `POST /rfqs/:id/award` - body `{ quoteId, costCenterId?, confirmExpired? }`. Needs status SENT or CLOSED and a RECEIVED quote that prices every line. In one transaction under a row lock it sets AWARDED and creates a DRAFT requisition owned by the RFQ creator with the awarded supplier, the RFQ lines and the quoted unit prices, stores its id in `requisition_id`, and writes audit events on the RFQ and the requisition. `costCenterId` is required only when the RFQ has none; if the RFQ has one and the body names a different one, 400. A quote past its `validUntil` date is refused with 409 unless `confirmExpired: true`; an API token request that sets it gets 403, so an agent must ask the person who owns the token. Totals above 2147483647 minor units are refused with 400, here and on `POST /requisitions` and order templates. Returns 201 `{ rfqId, requisitionId, totalMinor }`. A second or concurrent award gets 409. The requisition then follows the normal submit, approval, budget and PO flow.

### Attachments
- `POST /attachments` - multipart: `file`, `entityType` (requisition | purchase_order | invoice | contract), `entityId`. Allowlist: pdf/png/jpeg/webp/txt/zip, <=10 MB
- `GET /attachments` - lists attachment metadata (id, entityType, entityId, filename, sizeBytes, uploadedByUserId, createdAt)
- `GET /attachments/:id` - streamed download
- `DELETE /attachments/:id` - uploader or ADMIN only

### Master data
Suppliers, cost centers, budgets and approval rules. Each resource has the same five routes; replace `:resource` with `suppliers`, `cost-centers`, `budgets` or `approval-rules`.
- `GET /:resource?includeArchived=true` - any authenticated user. Lists active records; `includeArchived=true` adds archived ones. Response keys: `{ suppliers }`, `{ costCenters }`, `{ budgets }`, `{ approvalRules }`.
- `GET /:resource/:id` - any authenticated user. 404 for an unknown or malformed id.
- `POST /:resource` - create, 201 with the record. Roles in the AuthZ matrix.
- `PATCH /:resource/:id` - edit the fields sent. 409 for an archived record.
- `POST /:resource/:id/archive` - ADMIN only. Sets `archivedAt`; nothing is deleted. Archiving twice is a no-op.

Bodies (all validation failures come back together as one 400 `VALIDATION`, messages joined with `; `):
- Supplier: `{ name, email? }`. 409 when an active supplier has the same name (ignoring case).
- Cost center: `{ name }`. Same duplicate rule.
- Budget: `{ costCenterId, yearMonth: "YYYY-MM", budgetedMinor, currency }`; PATCH takes only `budgetedMinor`. One budget per cost center and month (409); creating it again over an archived one restores that row. The cost center must be active.
- Approval rule: `{ minMinor, maxMinor?: number|null, approverRole: "MANAGER"|"FINANCE"|"ADMIN", currency, sequence? }`. `sequence` defaults to the next free step of that currency. The domain rule-set check runs over the active rules of the same currency: `maxMinor` must be above `minMinor`, and bounded bands may touch but not overlap (400 "This amount band overlaps step N").
- `currency` is one of EUR, USD, GBP, CZK, PLN, CHF. Amounts are integer minor units.

Archived suppliers and cost centers are left out of `GET /meta/options` and rejected by `POST /requisitions` (400). Archived approval rules are ignored when a requisition is submitted; an archived budget counts as no budget when ordering.

- `POST /suppliers/import`, `POST /cost-centers/import` - ADMIN only. Body `text/csv`, at most 1 MB and 2,000 rows, header `name,email` (suppliers) or `name` (cost centers). Rows upsert by name among active records, ignoring case. Response `{ created, updated, skipped, errors: [{ row, message }] }`; `row` counts the header as line 1 and rejected rows are listed, not counted.

### Contracts
Supplier contracts with dates, value, owner and the signed document (attach it with `POST /attachments`, `entityType=contract`). All dates are calendar dates (`YYYY-MM-DD`), amounts are integer minor units. Every authenticated role may read, but what a reader sees depends on who they are (see Read policy below). Writes need ADMIN or FINANCE.
- `GET /contracts?status&supplierId&ownerId&categoryId&expiringWithinDays&limit&offset` - `{ contracts, limit, offset }` with the house paging (`limit` 1 to 100, default 50), newest first, or by notice deadline when `expiringWithinDays` is set. `status` is one of DRAFT, ACTIVE, EXPIRING, EXPIRED, TERMINATED (the computed status). Status and date bounds are evaluated in SQL.
- `GET /contracts/expiring?days=N` - `{ days, contracts }`: ACTIVE or EXPIRING contracts whose notice deadline (the end date when there is no notice period) is at most N days away, including ones already past their deadline but not yet ended, sorted by deadline. `days` defaults to `CONTRACT_ALERT_DAYS` (60); `limit` and `offset` page it the same way, response `{ days, contracts, limit, offset }`. "Today" is the calendar day in `HEXPROCURE_TIMEZONE` (default UTC).
- `GET /contracts/:id`, `POST /contracts`, `PATCH /contracts/:id`, `DELETE /contracts/:id` (DRAFT only; 409 while attachments exist).
- `POST /contracts/:id/activate` (DRAFT to ACTIVE), `POST /contracts/:id/renew` `{ endDate }` (extends the end date of an ACTIVE contract; must be after the running term's end and not in the past), `POST /contracts/:id/terminate` `{ reason }` (ACTIVE to TERMINATED, reason required).
- Create body: `{ supplierId, title, type: MSA|SUPPLY|SERVICE|LICENCE|LEASE|NDA|OTHER, startDate, endDate?, noticePeriodDays?, autoRenew?, renewalTermMonths?, totalValueMinor?, currency?, ownerUserId, costCenterId?, notes?, categoryId? }`. `categoryId` must be an active category (400 for an unknown, archived or malformed id) and null clears it. `endDate` and `costCenterId` null means open ended and none. `autoRenew` needs `renewalTermMonths` and `endDate`; `endDate` may not be before `startDate`. All validation failures return together as one 400.
- PATCH: every field while DRAFT; while ACTIVE only `notes`, `ownerUserId` and `categoryId` (400 otherwise, use `renew` for the end date); TERMINATED is read only (409).
- Every contract is returned with computed fields next to the stored ones: `effectiveStatus`, `noticeDeadline`, `currentEnd`, `nextRenewalEnd` (auto-renew only), `daysToDeadline`, `daysToEnd`, `supplierName`, `ownerName`, `categoryName`. `categoryId` and `categoryName` are null for an uncategorised contract and are public fields: every role gets them. Stored dates are never rewritten by the passage of time.
- Read policy (`contractView` in `src/domain/contracts.ts`, one definition used by the three read routes and every page). Every signed-in role sees that a contract exists: `id`, `number`, `title`, `supplierId`, `supplierName`, `type`, `status`, `effectiveStatus`, `startDate`, `endDate`, `currentEnd`, `noticeDeadline`, `nextRenewalEnd`, `daysToDeadline`, `daysToEnd`, `noticePeriodDays`, `autoRenew`, `renewalTermMonths`, `ownerUserId`, `ownerName`, `categoryId`, `categoryName`, `createdAt`. Only ADMIN, FINANCE and the contract's owner also get `totalValueMinor`, `currency`, `notes`, `terminationReason`, `costCenterId` and the documents. For everyone else those fields are omitted and the object carries `restricted: true`; the full shape carries `restricted: false`. A token request follows its owner user's role exactly like a session: `contracts:read` never widens it. Write responses (ADMIN and FINANCE only) are always full.
- Contract documents (attachments with `entityType=contract`): upload, download and delete need ADMIN, FINANCE or the contract owner (403 otherwise). Uploads to a TERMINATED contract are 409, to an unknown one 404. `GET /attachments` and `GET /meta/entities?type=contract` leave out contracts the caller may not open. Deleting a document of a contract that is ACTIVE or TERMINATED needs ADMIN or FINANCE (403 for the owner); the delete takes the contract row lock, is audited as `DOCUMENT_DELETED` with the file name, and the stored file goes after the commit. Deleting a DRAFT removes its documents and stored files in the same step. `POST /contracts` accepts `Idempotency-Key` on token requests.
- Tokens: a contract created with a token is always owned by the token's owner (`ownerUserId` may be left out; another user is 400), and a token cannot change a contract's owner (403).
- Audit actions: CREATED, UPDATED, ACTIVATED, RENEWED (`{ from, to }`), TERMINATED (`{ reason }`), DELETED.

### Categories
A small spend category tree for 5 to 200 person companies: two levels at most (a subcategory cannot have children), an optional owner and short code, and a supplier list with preferred flags per category. Reads are open to any authenticated user; every write is ADMIN only, the same as cost centers. No resource uses PUT or DELETE.
- `GET /categories?includeArchived=true`, `GET /categories/:id`, `POST /categories`, `PATCH /categories/:id`, `POST /categories/:id/archive` - the master-data routes above. Response key `{ categories }`. Record: `{ id, name, code, parentId, ownerUserId, archivedAt }`. Create body `{ name, code?, parentId?, ownerUserId? }`; `null` clears `code`, `parentId` and `ownerUserId` on PATCH.
- Rules: 409 when an active category with the same name (ignoring case) already exists under the same parent (top-level names are compared with each other); 400 for a parent that is unknown, archived or itself a subcategory, for moving a category that has subcategories below another one, for an unknown owner, and for the name "Uncategorised" (reserved for lines without a category); 400 when archiving a category that still has active subcategories; 409 when editing an archived one.
- `GET /categories/:id/suppliers` - `{ suppliers: [{ supplierId, name, preferred }] }`, active suppliers only.
- `POST /categories/:id/suppliers` - ADMIN. Replaces the whole list. Body `{ suppliers: [{ supplierId, preferred?: boolean }] }` (`preferred` defaults to false, at most 500 entries). 400 for an unknown or archived supplier or one listed twice; 409 for an archived category. Returns the new list. State-changing, so POST rather than PUT.
- `POST /categories/starter` - ADMIN. Adds the 12 starter groups (IT hardware, Software and subscriptions, Office supplies, Facilities, Marketing, Professional services, Travel, Logistics, Raw materials, Equipment and tools, Telecom, Other) that do not exist yet. A name that exists in any case, archived or not, is left alone. Idempotent. Response `{ created, skipped }`. Never runs on its own, not in a migration either.
- `POST /categories/import` - ADMIN. `text/csv`, same caps as the other imports, header `name,code,parent`. `parent` names an active top-level category and must appear before its children in the file. Known names are skipped. Response `{ created, updated, skipped, errors }`.
- Requisition and order-template lines take an optional `categoryId`, and so do contracts and RFQs (an RFQ is filed under one category, set while it is a DRAFT). Awarding an RFQ gives every requisition line it creates the RFQ's category, even if that category was archived after the RFQ was created; an RFQ without one leaves the lines uncategorised. Existing lines stay uncategorised and show as "Uncategorised".

### Recurring order templates
- `POST /order-templates` - `{ name, supplierId, costCenterId, cadence: MONTHLY|QUARTERLY|YEARLY, nextRunDate?, lines: [{ description, quantity, unitPriceMinor, kind?, categoryId? }] }`. A template line's `categoryId` is copied to the generated requisition line.
- `GET /order-templates`
- `POST /order-templates/run` - cron hook (ADMIN/FINANCE): generates DRAFT requisitions for due templates, advances their run date. Each run creates at most one draft per due template and moves its run date one cadence step, so a template that is behind catches up one period per run. Each run first takes a blocking Postgres advisory lock, so overlapping runs queue and the second creates no second draft for the same template. A template whose requester is deactivated is not generated: it is listed in `skipped` as `{ templateId, reason: "requester deactivated" }` and its run date does not move.

### Integrations
- `POST /integrations/dispatch` - ADMIN/FINANCE. Registers the connectors (CSV, email, QBO when `QBO_CLIENT_ID` and `QBO_CLIENT_SECRET` are set, webhook when `INTEGRATION_WEBHOOK_URL` is set; every connector that handles the event type receives it, and delivery is tracked per connector) and drains up to 100 pending outbox events. Each run holds one Postgres advisory lock; when another node holds it the answer carries `busy: true` and all counts are 0 (`busy` is false otherwise). Delivery is at least once per connector: a mail can repeat, a CSV row can repeat with the same `event_id`. The `INVOICE_APPROVED` event payload keeps `totalMinor` net and adds `taxMinor` and `grossMinor` (null when a line rate is unknown).
- `GET /integrations/qbo/connect` - ADMIN only. Redirects to Intuit OAuth. 501 unless `QBO_CLIENT_ID` and `INTEGRATION_REDIRECT_URI` are set.
- `GET /integrations/qbo/callback` - OAuth return; validates the state cookie and stores encrypted tokens. 400 on invalid state.
- `POST /integrations/qbo/disconnect` - ADMIN only.
- `GET /integrations/qbo/status` - any authenticated user. `{ connected, status, realmId, refreshExpiresAt, lastError }`.

### Analytics
- `GET /analytics/summary` - FINANCE/ADMIN. Approved-invoice totals per currency and top supplier.
- `GET /analytics/spend?groupBy=supplier|costCenter|category|month&level=top|leaf&from&to` - FINANCE/ADMIN. `groupBy` defaults to `supplier`. Response `{ rows: [{ key, currency, totalMinor, documentCount }] }`, one row per group and currency, largest first.
  - `groupBy=category` attributes each approved invoice line to the category of the PO line it bills. Rows also carry `categoryId` and `parentId`. `level=top` (default) rolls subcategories into their top-level parent, whose own direct spend is included; `level=leaf` keeps subcategories apart with the key `"Parent / Child"` (`parentId` set). A line without a category, or an invoice line not tied to a PO line, lands in the row `{ key: "Uncategorised", categoryId: null }`. `documentCount` counts each invoice once per row, so an invoice that spans two subcategories counts once in their parent. Archived categories stay in the report. Spend per invoice line is `amountMinor` when set (service lines), else `quantity * unitPriceMinor`, summed as 64-bit; a total beyond 2^53 fails instead of rounding. Per currency the category totals add up to the supplier totals. `level` other than `top` or `leaf` is a 400; the parameter is ignored for the other groupings.
- `GET /analytics/accruals?groupBy=supplier|costCenter&asOf=YYYY-MM-DD` - FINANCE/ADMIN, scope `analytics:read`. `groupBy` defaults to `supplier`; `asOf` defaults to today in `HEXPROCURE_TIMEZONE`. Response `{ totals: [{ currency, receivedNotInvoicedMinor, openCommitmentMinor }], rows: [{ key, currency, receivedNotInvoicedMinor, openCommitmentMinor }] }`. Totals and rows are per currency and never summed across currencies; rows with both figures zero are left out. A bad `groupBy` or `asOf` is a 400.
  - Goods line: received not invoiced is `max(0, received - invoiced) * unitPrice`; open commitment is `max(0, ordered - received) * unitPrice`, for OPEN purchase orders only. Service line: the accepted amount (the whole ordered amount once any receipt exists, as matching treats it) minus the invoiced amount, and the unaccepted remainder as open commitment. Invoices count as invoiced when MATCHED or APPROVED, the same rule matching uses. Cancelled purchase orders count for nothing.
  - Limits: `asOf` filters receipts and invoices by the time the record was created, in `HEXPROCURE_TIMEZONE`, because the invoice issue date is optional. Purchase orders created after `asOf` are left out. Purchase order status and invoice status are the current ones, not the status on `asOf`, because status history is not stored: an invoice created before `asOf` and approved after it counts as invoiced on `asOf`. Amounts are net: tax exists on invoice lines only and analytics and accruals do not read it.

### Meta and licence
- `GET /meta/options` - `{ suppliers, costCenters, categories }`. Suppliers and cost centers are `{ id, name }` lists; `categories` are active ones as `{ id, name, parentId, preferredSupplierIds }` where `name` is the path (`"IT hardware / Laptops"` for a subcategory). Any authenticated user.
- `GET /meta/entities?type=requisition|purchase_order|invoice` - latest 50 entries for the attachment picker: `{ id, status }` for requisitions and purchase orders, `{ id, number }` for invoices. Not translated; the UI builds the labels. 400 without `type`.
- `GET /license` - ADMIN only. Current licence tier and validity.

### Health
- `GET /api/health` (outside `/api/v1`, public).


## Status machines

```
Requisition: DRAFT → SUBMITTED → APPROVED | REJECTED ; APPROVED → ORDERED (PO created) ; ORDERED → APPROVED (PO cancelled)
PO:          OPEN → CLOSED (fully received / accepted) ; OPEN → CANCELLED
Invoice:     PENDING → MATCHED | EXCEPTION → APPROVED (from MATCHED only; EXCEPTION invoices can be re-matched)
RFQ:         DRAFT → SENT → CLOSED → AWARDED ; SENT → AWARDED ; CANCELLED from DRAFT, SENT or CLOSED
Quote:       RECEIVED ⇄ WITHDRAWN (re-entering a quote makes it RECEIVED again)
```

## AuthZ matrix (enforced per endpoint)

| Action | Requester | Manager | Finance | Admin |
|---|---|---|---|---|
| Read requisitions, POs, invoices (list and detail) | ✓ | ✓ | ✓ | ✓ |
| Create requisition / submit | ✓ | ✓ | ✓ | ✓ |
| Approve/reject a step | – | ✓ (steps routed to MANAGER) | ✓ (steps routed to FINANCE) | ✓ (any step) |
| Order an approved requisition | ✓ | ✓ | ✓ | ✓ |
| Send PO / download PDF | ✓ | ✓ | ✓ | ✓ |
| Cancel PO | – | ✓ | ✓ | ✓ |
| Receive goods, accept services | ✓ | ✓ | ✓ | ✓ |
| Create invoice, run match | ✓ | ✓ | ✓ | ✓ |
| Approve invoice | – | – | ✓ | ✓ |
| Set payment terms or dates, record or undo payment (session only, no Bearer token) | – | – | ✓ | ✓ |
| Send an invitation link (session only, no Bearer token) | – | – | – | ✓ |
| Analytics (summary, spend, accruals) | – | – | ✓ | ✓ |
| Dispatch outbox, run order templates | – | – | ✓ | ✓ |
| Sourcing: read RFQs, create and edit own draft RFQ | ✓ | ✓ | ✓ | ✓ |
| Sourcing: send, close, quote, withdraw, award, cancel a live RFQ | – | ✓ | ✓ | ✓ |
| API tokens, QBO connect/disconnect, licence | – | – | – | ✓ |
| Revoke a user's sessions | – | – | – | ✓ |
| List, create, change role or name, deactivate, reactivate users (session only, no Bearer token) | – | – | – | ✓ |
| Delete attachment | own uploads | own uploads | own uploads | ✓ |
| Read suppliers, cost centers, budgets, approval rules | ✓ | ✓ | ✓ | ✓ |
| Create or edit suppliers and budgets | – | – | ✓ | ✓ |
| Create or edit cost centers and approval rules | – | – | – | ✓ |
| Archive any master data record, CSV import | – | – | – | ✓ |
| Read contracts and the expiring list (dates, status, supplier, owner) | ✓ | ✓ | ✓ | ✓ |
| See contract value, currency, notes, termination reason and documents | owner only | owner only | ✓ | ✓ |
| Create, edit, activate, renew, terminate, delete contracts | – | – | ✓ | ✓ |
| Read categories and their suppliers | ✓ | ✓ | ✓ | ✓ |
| Create, edit, archive categories; set category suppliers; load starter categories | – | – | – | ✓ |
