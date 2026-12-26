# HexProcure v0.1.0: Functional Specification (as built)

Written 2026-10-20 from the code on `main`; facts re-checked against the code on 2026-10-21.
This document describes what the software does today. Roadmap lives in
`ai-roadmap.md`; the review that accompanies this spec lives in `review-2026-10-20.md`.

## 1. Purpose and users

Self-hosted procure-to-pay for 10 to 50 person companies. Replaces email and
spreadsheets with a controlled loop: request, approve, order, receive, match
invoice, export to the accounting system.

| Role | Can do |
|---|---|
| REQUESTER | create and submit requisitions, order approved requisitions, send POs, record receipts, match invoices, upload attachments |
| MANAGER | everything above, plus approve or reject approval steps routed to MANAGER, cancel POs |
| FINANCE | everything above, plus enter invoices and credit notes, approve order invoices and credit notes, approve steps routed to FINANCE, analytics (including the accruals report), dispatch outbox, run recurring templates |
| ADMIN | everything, plus API tokens, QBO connect/disconnect, licence view, user administration (list, create, change role or name, deactivate, reactivate; revoking a user's sessions), any approval step |

Auth: email + password (scrypt), HMAC-SHA256 signed session cookie (7 days,
`HttpOnly`, `SameSite=Lax`) backed by a server-side `sessions` row that logout or an ADMIN can revoke, plus machine API tokens (`Bearer hxp_…`, SHA-256
hashed at rest, ADMIN-managed, revocable). `src/proxy.ts` enforces CSRF origin
checks and rate limits (login and register 10/min, other `/api/*` GET and HEAD requests 300/min, other methods 60/min by default, per client IP and `/api/v1/<resource>` prefix) on every `/api/*` route. The counters live in process memory; with `REDIS_URL` set they live in Redis and all app nodes share one budget, and if Redis is unreachable each node falls back to its own memory counters (`docs/rate-limiting.md`). A deactivated user cannot sign in, their sessions are rejected and the API tokens they own stop resolving.

## 2. Core flow

```mermaid
stateDiagram-v2
    direction LR
    state "CANCELLED" as REQ_CANCELLED
    state "REJECTED" as INV_REJECTED
    state "VOIDED" as INV_VOIDED
    state Requisition {
        DRAFT --> SUBMITTED: submit (resolves approval chain)
        SUBMITTED --> APPROVED: every step approved
        SUBMITTED --> REJECTED: any step rejected
        SUBMITTED --> DRAFT: withdraw (requester)
        REJECTED --> DRAFT: edit (requester)
        DRAFT --> REQ_CANCELLED: cancel (requester or ADMIN)
        SUBMITTED --> REQ_CANCELLED: cancel (ADMIN)
        APPROVED --> REQ_CANCELLED: cancel (ADMIN, no live order)
        REJECTED --> REQ_CANCELLED: cancel (ADMIN)
    }
    state PurchaseOrder {
        OPEN --> CLOSED: all GOODS lines fully received, all SERVICE lines accepted
        OPEN --> CANCELLED: cancel (releases budget)
    }
    state Invoice {
        PENDING --> MATCHED: no exceptions
        PENDING --> EXCEPTION: UNMATCHED_LINE / QUANTITY_MISMATCH / OVER_INVOICED / PRICE_MISMATCH
        MATCHED --> APPROVED_INV: approved (see 2.4)
        PENDING --> INV_REJECTED: reject (order invoice, credit note)
        EXCEPTION --> INV_REJECTED: reject (order invoice, credit note)
        MATCHED --> INV_REJECTED: reject
        INV_REJECTED --> MATCHED: resubmit (invoice, by the person who entered it)
        INV_REJECTED --> PENDING: resubmit (invoice with an order)
        APPROVED_INV --> INV_VOIDED: void (credit note)
    }
    APPROVED --> OPEN: order (budget guard, reservation)
    OPEN --> PENDING: invoice against PO
```

### 2.1 Requisition
- Created by any user against one supplier and one cost center, single currency (default EUR), with lines `{description, quantity, unitPriceMinor, kind: GOODS|SERVICE}`.
- Submit resolves the approval chain from `approval_rules` (ordered amount bands with `minMinor`, optional `maxMinor`, `approverRole`). Total falls in exactly one band; boundary amounts go to the higher band; open-ended bands act as escalation steps so one requisition can need several sequential approvals. Overlapping bands and mixed currencies are rejected when the chain is resolved on submit, and a submit with no matching rule fails.
- One `approvals` row per step. Approvers see only tasks routed to their role; ADMIN can decide any step. Reject on any step rejects the requisition. The person who requested a requisition cannot approve it, an ADMIN included (403 `The person who requested a requisition cannot approve it`; the sentence adds the missing role when no other active user holds it); the requester can still reject it. `POST /approvals/:id/decide` is for signed-in sessions only. The approval inbox lists `SUBMITTED` requisitions only. The requester can then edit a `REJECTED` requisition (it becomes `DRAFT`) and submit it again. The requester withdraws a `SUBMITTED` requisition (back to `DRAFT`), and a draft is cancelled by its requester or an ADMIN while a `SUBMITTED`, `APPROVED` or `REJECTED` requisition is cancelled by an ADMIN only, with no live purchase order (`CANCELLED` is final; cancel the order first, which returns the requisition to `APPROVED`). Withdraw, edit and cancel set `superseded_at` on the live approval rows; a resubmit starts a new round from step one, and an agent token never auto-approves a requisition that has an earlier approval row. All three are session only (`src/lib/services/p2p/requisition-lifecycle.ts`).
- Order templates (`order_templates`, cadence MONTHLY / QUARTERLY / YEARLY, `nextRunDate`) generate DRAFT requisitions when `POST /order-templates/run` is called. A template whose requester is deactivated is skipped and listed in `skipped` with the reason "requester deactivated"; the template stays active with its run date unchanged. After the requester is reactivated, each run creates one draft and advances the date one cadence step until the date passes today, so one draft per missed period. Each run first takes a blocking Postgres advisory lock, so overlapping runs queue and the second creates no second draft for the same template.

### 2.2 Purchase order
- `POST /requisitions/:id/order` on a fully approved requisition creates a PO with lines mirrored from the requisition.
- Budget guard: monthly budget per cost center (`budgets`, keyed by `yearMonth`). PO creation reserves its total in `budget_reservations` inside one transaction with `SELECT … FOR UPDATE`, so concurrent orders cannot double-spend. Insufficient budget fails with `BUDGET_EXCEEDED` carrying the available amount. Cancel releases the reservation.
- PO PDF (`@react-pdf/renderer`) in two variants: `supplier` (no cost center or requester) and `internal`. `POST /purchase-orders/:id/send` emails the supplier variant via SMTP and writes a `PO_SENT` audit event; allowed only while OPEN.
- `GET /purchase-orders/:id/lines` returns the PO lines. Ordering fails with `INVALID_STATE` when the cost center has no budget for the month.

### 2.3 Goods receipt
- Receipts per PO line. GOODS: cumulative received ≤ ordered, enforced in the domain. SERVICE: acceptance flag instead of quantity.
- PO auto-closes when every GOODS line is fully received and every SERVICE line has at least one acceptance.

### 2.4 Invoice and matching
- Entry needs FINANCE or ADMIN. Invoice `{supplierId, purchaseOrderId, number, lines[{poLineId?, quantity, unitPriceMinor, amountMinor?}]}`. Invoice number is unique per supplier among documents that are not `REJECTED` or `VOIDED`.
- Matching (`src/domain/matching.ts`) checks each line: `UNMATCHED_LINE` (no or unknown PO line), `QUANTITY_MISMATCH` (cumulative invoiced > received), `OVER_INVOICED` (cumulative invoiced across invoices > ordered), `PRICE_MISMATCH` (deviation > max(2 %, 0.5 minor units)). `QUANTITY_MISMATCH` and `OVER_INVOICED` use the cumulative invoiced quantity including prior invoices. SERVICE lines compare cumulative `amountMinor` against the PO line amount (`OVER_INVOICED_AMOUNT`) and the accepted amount (`SERVICE_NOT_ACCEPTED`).
- Terms and tax. `POST /invoices` also takes `issueDate`, `dueDate`, `paymentTermsDays` (0 to 365), a `taxRateBps` per line and `statedTaxMinor`. Tax of one line is net x rate / 10000, rounded half away from zero to the minor unit (`Money.taxAt`); the rate is in basis points, and `NULL` means unknown, never 0. Rates exist on invoice lines only. `totalMinor` stays net; reads add `taxMinor`, `grossMinor`, `statedTaxMinor` and `taxDifferenceMinor` (stated minus computed, null when a rate is unknown). A tax difference is shown on the invoice page and does not block approval. Budgets, approval bands, matching, analytics, accruals and the QuickBooks bill stay net. Requisitions and purchase orders are net.
- Payment. `payment_status` has three values: `UNPAID`, `SCHEDULED` (the invoice is in a live payment file) and `PAID`; it is `PAID` if and only if `paid_on` is set. FINANCE and ADMIN record payment on `APPROVED` invoices that are `UNPAID` or `SCHEDULED` and undo it, by session only. Undo gives `SCHEDULED` while the invoice is in a live payment file, else `UNPAID`. The due date defaults to issue date plus terms; an explicit due date wins. `overdue` is derived (`APPROVED`, not `PAID`, due date before today in `HEXPROCURE_TIMEZONE`; a `SCHEDULED` invoice can be overdue) and never stored.
- Aging report. `GET /analytics/aging` and the page `/analytics/aging`, FINANCE and ADMIN. Open invoices (`INVOICE`, `APPROVED`, not `PAID`, open amount above 0) per supplier and currency in six buckets: not due, 1 to 30, 31 to 60, 61 to 90, over 90 days past due, no due date. Open amount is net plus the tax stated on the invoice when one was entered, else net plus the computed tax when every line has a rate, else net alone, minus the same figure of each `APPROVED` credit note. Tax is unknown when there is no stated tax and a line without a rate, on the invoice or on one of its `APPROVED` credit notes. State of today, no history; at most 5,000 invoices read; CSV with `?format=csv`.
- Supplier bank details. One IBAN per supplier, set by FINANCE or ADMIN and confirmed by a different ADMIN; a change clears the confirmation. IBAN check: pattern and mod 97 digits. Session only.
- Payment file. FINANCE and ADMIN export 1 to 500 open EUR invoices as one ISO 20022 `pain.001.001.09` file (`POST /payment-files`, page `/invoices/payments`): one transaction per invoice, execution date from today to 365 days ahead, debtor from `PAYMENT_DEBTOR_NAME` and `PAYMENT_DEBTOR_IBAN`. The supplier needs confirmed bank details. The export refuses the whole request, with every problem listed, and writes nothing if one invoice fails. Exported invoices become `SCHEDULED`. The file is stored once with its SHA-256 and downloads serve the stored bytes after a hash check. Cancelling a file releases its invoices; it is refused while one of them is `PAID`. A FINANCE or ADMIN session can mark a file as sent (`POST /payment-files/:id/sent`); the mark has no undo, the app does not know what the bank did with a file, and a marked file cannot be cancelled. One invoice is released from a file marked as sent with a reason (`POST /payment-files/:id/items/:itemId/release`): the invoice returns to `UNPAID`, the item keeps its row, and the file, its bytes and its totals do not change. A file not marked as sent can be cancelled after a download; the page warns. A credit note cannot be approved while its invoice is `SCHEDULED`. The tests validate the file against the ISO 20022 XSD; the file has not been sent to a bank.
- Clean result → `MATCHED`; otherwise `EXCEPTION` with a structured exception list stored on the invoice. Only `MATCHED` invoices can be approved, in a signed-in session (no API token). Order invoices and credit notes need FINANCE or ADMIN, and the person who entered the document cannot approve it, an ADMIN included (403 `The person who entered an invoice cannot approve it`, or `... a credit note ...`; an unknown creator skips the rule). An invoice entered with an API token counts as entered by the token's owner. Approval emits `INVOICE_APPROVED` to the outbox.
- Without a purchase order. Fields: `currency`, `issueDate`, and per line `description` and `costCenterId`; no `poLineId` or `amountMinor`. Path: `MATCHED` at creation, one approve call per step of the amount band (step role or ADMIN), then `APPROVED`. The last step reserves the net per cost center in the budget of the issue month; a missing, too small or other-currency budget refuses it. The person who entered the invoice cannot approve it and no person decides two steps; an ADMIN is bound too (a row with no recorded creator skips the first rule). The role of the current step or an ADMIN can reject it from `MATCHED` with a reason (`POST /invoices/:id/reject`, the person rules do not bind a reject, no budget is touched); The person who entered a rejected invoice can resubmit it (`POST /invoices/:id/resubmit`, session only, FINANCE or ADMIN): the same row goes back to `MATCHED`, or to `PENDING` for an invoice with an order, with a new approval round from step one; supplier, order and currency cannot change, and the old round is kept in the audit row `RESUBMITTED`. An invoice with an order is rejected by FINANCE or ADMIN from `PENDING`, `MATCHED` or `EXCEPTION`, like a credit note. Terms of a rejected or voided invoice cannot change (409).
- Credit note (`kind` `CREDIT_NOTE`, `creditedInvoiceId`). Credits one `APPROVED` invoice of the same supplier with positive amounts. Path: `PENDING`, `MATCHED` or `EXCEPTION` (`OVER_CREDITED`), `APPROVED` by FINANCE or ADMIN in one step. A goods line keeps a unit price the invoice billed and is capped by the quantity billed at that price; service lines and no-order cost centers are capped by amount; the total is capped by the invoice net. `MATCHED` and `APPROVED` credit notes count toward these caps; only `APPROVED` ones free order quantity or amount and lower spend. A service order line is credited with quantity 1 and only its amount comes back: `quantityInvoiced` does not drop. A credit note cannot be paid, has no payment terms and is not sent to QuickBooks. FINANCE or ADMIN reject a credit note from `PENDING`, `MATCHED` or `EXCEPTION` (`REJECTED` is final, and a rejected note counts for nothing). An `APPROVED` note is voided with a reason (`POST /invoices/:id/void`, FINANCE or ADMIN, not the recorded approver, session only): it becomes `VOIDED`, stops counting for the cap, order quantities, `creditedMinor`, aging and analytics, and its budget rows are deleted. A void is refused while the credited invoice is `SCHEDULED` or in a live payment file, when the freed order quantity was invoiced again, and when the returned budget was spent. The event `CREDIT_NOTE_VOIDED` goes to the webhook connector and, as a `CREDIT_NOTE_VOID` row in its own daily file, to the CSV connector; QuickBooks gets nothing.

### 2.5 AI-assisted invoice intake
- `POST /invoices/extract` (multipart PDF/image) → PaddleOCR sidecar (`services/ocr`, FastAPI, self-hosted) returns text + per-line confidence → deterministic regex parser (`invoice-parser.ts`) extracts invoice number, issue date, grand total (EU decimal-comma aware, minor units), VAT ID, and a HIGH/LOW confidence flag. The parsed currency is always EUR.
- Output is a draft for a human to complete. The parser extracts no line items. When `ANTHROPIC_API_KEY` is set (model `claude-opus-5-6`, override with `INTEGRATION_LLM_MODEL`), an LLM proposes invoice lines from the OCR text (`linesSource: "llm"`, usage logged in `llm_usage`); otherwise `lines` is empty (`linesSource: "none"`). The route returns 501 unless `INTEGRATION_OCR_URL` is set.

- `POST /invoices/import` (multipart: an XML of at most 5 MiB, or a PDF of at most 10 MiB with an XML invoice attached) parses UBL 2.1 Invoice and CreditNote and CII CrossIndustryInvoice XML into a draft with proposed links (purchase order, supplier, credited invoice). FINANCE or ADMIN, by session or by a token with `invoices:write`. It writes nothing; a person saves through `POST /invoices`, and the New invoice page then attaches the XML. Details and status codes: `api-contract.md`.

### 2.6 Attachments
- Files on requisitions, POs, invoices. Allowlist pdf/png/jpeg/webp/txt/zip/xml, ≤10 MB; downloads are sent with `nosniff`, stored under a random storage key (`file-store.ts`): on local disk by default, in an S3-compatible bucket when `S3_BUCKET` is set (`s3-file-store.ts`, chosen in `create-file-store.ts`). Delete by uploader or ADMIN.

### 2.6a Contracts
A register of supplier contracts for a 5 to 200 person company: title, type, supplier, owner, start and end date, notice period, auto-renew with a renewal term, total value, cost center, an optional category, notes, and the signed document attached. There is no clause library, redlining, e-signature or AI extraction.
- Stored status is only DRAFT, ACTIVE or TERMINATED. Allowed moves: DRAFT to ACTIVE, ACTIVE to TERMINATED (reason required). Only DRAFT contracts can be deleted or fully edited. An ACTIVE contract takes only notes, owner and category edits plus an explicit end-date extension (`renew`).
- Effective status for a given day (`src/domain/contracts.ts`, pure, today is always passed in; services compute today in `HEXPROCURE_TIMEZONE`, default UTC; list filters run in SQL that a test compares with the domain over every boundary day): EXPIRED when the running term has ended; EXPIRING from `CONTRACT_ALERT_DAYS` (default 60) before the notice deadline until the end date; otherwise ACTIVE. Notice deadline is end date minus notice period days (the end date itself when there is no notice period); open-ended contracts have no deadline and never expire.
- Auto-renew contracts never become EXPIRED. The running term is the stored end date, rolled forward in whole renewal terms (always counted from the stored end date, so a 31 January end stays on month-end) until it is today or later. The next renewal end date is shown, but stored dates are never changed by the clock.
- Who sees what: every signed-in role sees that a contract exists with number, title, supplier, type, status, dates, notice deadline, next renewal and owner, so a requester can tell that a contract covers a supplier. Value, currency, notes, termination reason, cost center and documents are for ADMIN, FINANCE and the contract owner; everyone else gets a "Restricted" marker in the UI and `restricted: true` in the API. One pure function (`contractView`) decides this for the API, the list, the detail page, the supplier page and the dashboard card. Tokens follow their owner user's role.
- Alerts: the dashboard card "Contracts needing attention" (max 5) and `GET /contracts/expiring` list contracts at or past their notice deadline. When `INTEGRATION_DISPATCH_INTERVAL_MS` is set the in-process scheduler also queues one `CONTRACT_EXPIRING` mail event to the owner per contract and notice deadline (`last_alerted_for_deadline`), delivered by the email connector (log only when `SMTP_URL` is unset). Without the scheduler, use the card and the API.

### 2.7 Money
All amounts are integers in minor units wrapped in `Money` (`src/domain/money.ts`). Arithmetic refuses mixed currencies, fractional minor units, and negative results unless allowed. Supported currencies: EUR, USD, GBP, CZK, PLN, CHF (requisition default EUR); display uses each currency's own fraction digits.

### 2.8 Audit
Every state change appends to `audit_events` (`entityType`, `entityId`, `action`, `actorUserId`, `payload`). Append-only.

### 2.9 Sourcing (RFQ and quote comparison)
For a purchase worth comparing, a buyer asks a few suppliers for a price before the requisition exists.
- An RFQ has a number (`RFQ-0001`), title, one currency, optional due date, cost center and category, 1 to 30 lines (description, whole quantity, optional unit) and 1 to 20 invited active suppliers. Archived suppliers cannot be invited.
- Status: DRAFT, SENT, CLOSED, AWARDED, CANCELLED. Lines and invitations are editable in DRAFT only. SENT emails each invited supplier at the address stored on the supplier record (never an arbitrary address); without `SMTP_URL`, or for a supplier with no address, the RFQ is still sent and the response names who was not emailed.
- A buyer (MANAGER, FINANCE, ADMIN) enters each supplier's quote: a unit price per line, optional validity date, lead time and notes. Entering again replaces it. A quote may be incomplete; it is listed but cannot win. A supplier can be withdrawn.
- The comparison puts suppliers in columns and lines in rows with a totals row. The lowest total and the lowest price per line are marked with text and a check mark as well as colour. Incomplete, withdrawn and expired quotes are shown with their own label and never marked lowest. Ties mark every tied quote.
- Award takes one complete quote. In one transaction under a row lock the RFQ becomes AWARDED and a DRAFT requisition is created for the RFQ creator with the awarded supplier, the RFQ lines and the quoted prices. The RFQ keeps the link; the requisition detail shows "From RFQ-xxxx". Awarding twice or concurrently produces one requisition. Approval, budget guard and PO creation are unchanged.
- Out of scope: supplier portal, auctions, scoring models.

## 3. Integrations

```mermaid
flowchart LR
    subgraph app[Next.js app]
        UI[UI pages] --> API[API routes /api/v1]
        API --> SVC[lib/services: p2p, recurring, analytics, attachments]
        SVC --> DOM[domain: money, approval, budget, matching]
        SVC -->|same tx| OUTBOX[(integration_events)]
        SVC --> DB[(Postgres)]
    end
    DISPATCH[POST /integrations/dispatch] --> OUTBOX
    OUTBOX --> CSV[CSV flat file]
    OUTBOX --> WH[Signed webhook]
    OUTBOX --> MAIL[SMTP notifications]
    OUTBOX --> QBO[QBO PurchaseOrder / Bill]
    EXTRACT[POST /invoices/extract] --> OCR[PaddleOCR sidecar]
    OCR --> PARSER[regex invoice parser]
    PARSER --> UI
```

- Transactional outbox: events `PO_CREATED`, `PO_CANCELLED`, `INVOICE_APPROVED`, `CREDIT_NOTE_APPROVED`, `CREDIT_NOTE_VOIDED`, `APPROVAL_REQUESTED`, `REQUISITION_DECIDED`, `INVOICE_EXCEPTION` are inserted in the same transaction as the business change.
- Dispatch runs through `POST /integrations/dispatch` (FINANCE/ADMIN, batch of 100) and, when `INTEGRATION_DISPATCH_INTERVAL_MS` is a positive integer, on an in-process timer (`compose.yaml` sets 60000). Both the route and the timer rebuild the connector registry from the environment (`registerConfiguredConnectors`, called from `src/instrumentation.ts` for the timer), so the timer delivers in a fresh process without a prior route call. The timer is safe in every app process: each run takes a Postgres advisory lock and a node that finds it taken skips the run (`busy: true`). Events without a registered connector stay PENDING. Each connector declares which events it handles; delivery returns ok / retryable / non-retryable. Failed events stay PENDING with `attempts` and `lastError`.
- Connectors: CSV (RFC-4180, header + line rows), generic webhook (HMAC-SHA256 `X-HexProcure-Signature`, 4xx non-retryable, 5xx/429/network retryable), email (nodemailer, log-only without `SMTP_URL`), QuickBooks Online (payload mappers; OAuth connect/callback/disconnect/status routes exist, tokens AES-encrypted with `INTEGRATION_ENC_KEY`; vendor and item references are kept in `qbo_sync_map`; not yet run against a live Intuit sandbox).
- Routing: the registry keeps a list of connectors per event type and every connector that handles an event receives it. Registration order is CSV (when `INTEGRATION_CSV_DIR` is set), email, QBO (when `QBO_CLIENT_ID` and `QBO_CLIENT_SECRET` are set), webhook (when `INTEGRATION_WEBHOOK_URL` is set; it handles `PO_CREATED`, `PO_CANCELLED`, `INVOICE_APPROVED` and `CREDIT_NOTE_APPROVED`). Delivery is tracked per connector in `delivered_connectors`; an event is DELIVERED when all of its connectors succeeded, and only a failed connector is retried.
- The CSV connector appends rows to one file per UTC day and event type in `INTEGRATION_CSV_DIR` (`src/lib/integrations/csv.ts`); there is no download route. With more than one app node the directory must be shared or dispatch must run on one node.

## 4. Analytics
- `GET /analytics/summary`: approved-invoice totals per currency, minus approved credit notes, and top supplier per currency. FINANCE/ADMIN only.
- `GET /analytics/aging` (`?format=csv` for CSV): FINANCE/ADMIN, scope `analytics:read`. Open invoices per supplier and currency in six buckets; see section 2.4 and `docs/api-contract.md`.
- `GET /analytics/accruals?groupBy=supplier|costCenter&asOf=YYYY-MM-DD`: received not invoiced and open commitment, per currency, never summed across currencies. FINANCE/ADMIN only. Section 4.2.
- `GET /analytics/spend?groupBy=supplier|costCenter|category|month&level=top|leaf&from&to`: totals and document counts from approved invoices, minus approved credit notes (not counted as documents). FINANCE/ADMIN only (`groupBy` defaults to `supplier`). `category` uses the category of each billed PO line, rolls subcategories into their parent with `level=top` and reports lines without a category as "Uncategorised" (section 4.1).

### 4.1 Categories
- A small tree for spend analysis: top-level categories with at most one level of subcategories, each with an optional short code and owner (a user), plus a supplier list per category where suppliers can be marked preferred. Archive replaces delete; a parent with active subcategories cannot be archived; names are unique per parent among active categories.
- Every requisition line, order-template line and PO line carries an optional `category_id`. Ordering copies it from the requisition line; recurring generation copies it from the template line. Lines created before categories existed stay null and show as "Uncategorised". Archiving a category does not change lines already on documents.
- The requisition form offers the active categories. When the chosen category has preferred suppliers and no supplier is selected yet, the form lists them as a hint; nothing is filled in automatically.
- ADMIN manages categories in the admin area, including the "Load starter categories" action (12 common top-level groups, idempotent, explicit only). The supplier detail page lists the categories a supplier is linked to. Other roles read.
- Contracts and RFQs can be filed under an active category (migration 0019). The category detail page (`/categories/:id`, any signed-in user) shows the owner and preferred suppliers, a Contracts block (number, title, supplier, effective status, notice deadline; never the value) and an Open RFQs block (DRAFT, SENT or CLOSED). The contract list filters with `?categoryId=`. Awarding an RFQ files each requisition line it creates under the RFQ's category.
- Out of scope: automatic classification, UNSPSC import, category strategies and savings pipelines.

### 4.2 Accruals (received not invoiced, open commitment)
Read-only report in `src/lib/services/accruals.ts` and `src/domain/accruals.ts`; no table and no state change.
- Goods line: received not invoiced is `max(0, received - invoiced) * unit price`; open commitment is `max(0, ordered - received) * unit price`, for OPEN purchase orders. Service line: accepted amount minus invoiced amount, and the unaccepted remainder as open commitment. Invoices count as invoiced when MATCHED or APPROVED, credit notes only when APPROVED. Cancelled purchase orders count for nothing.
- `asOf` (default today in `HEXPROCURE_TIMEZONE`) filters receipts, invoices and purchase orders by creation time. Statuses are the current ones, not the status on `asOf`, because status history is not stored. Amounts carry no VAT. Rows with both figures zero are left out.
- Shown on the Analytics page as the Accruals tab (`?by=accruals`). Details: `docs/api-contract.md`.

## 5. UI surfaces
Dashboard, Requisitions (list, new, detail), Sourcing (RFQ list, new, detail with quote comparison), Approvals inbox (inline approve/reject), Purchase orders (list, detail), Invoices (list, new, detail, payments at `/invoices/payments`), Suppliers (list, detail), Categories (detail), Contracts (list, new, edit, detail), Attachments, Recurring templates, Analytics (spend tabs, the Accruals tab and the aging report at `/analytics/aging`), Admin pages (suppliers, cost centers, budgets, approval rules, categories, and Users for ADMIN at `/admin/users`), Login. The requisition to PO to receipt to invoice flow runs in the UI and is covered by E2E tests. Server-rendered App Router pages with small client components.

## 6. API surface (all under `/api/v1`)

| Area | Endpoints |
|---|---|
| Auth | `POST auth/register`, `auth/login`, `auth/logout`; `GET/POST auth/tokens`, `DELETE auth/tokens/:id`; `POST users/:id/sessions/revoke`; public: `POST auth/password-reset`, `auth/password-reset/confirm`, `auth/invitations/accept` |
| Users | `GET/POST users`, `PATCH users/:id`, `POST users/:id/invitation` (ADMIN session only, no Bearer token) |
| Requisitions | `POST requisitions`, `PATCH requisitions/:id`, `POST requisitions/:id/submit`, `requisitions/:id/withdraw`, `requisitions/:id/cancel`, `POST requisitions/:id/order` |
| Sourcing | `GET/POST rfqs`, `GET/PATCH rfqs/:id`, `POST rfqs/:id/send`, `rfqs/:id/quotes`, `rfqs/:id/quotes/:quoteId/withdraw`, `rfqs/:id/close`, `rfqs/:id/cancel`, `rfqs/:id/award` |
| Approvals | `POST approvals/:id/decide` |
| Purchase orders | `POST purchase-orders/:id/receipts`, `GET purchase-orders/:id/pdf`, `POST purchase-orders/:id/send`, `POST purchase-orders/:id/cancel`, `GET purchase-orders/:id/lines` |
| Invoices | `POST invoices`, `PATCH invoices/:id` (terms), `POST/DELETE invoices/:id/payment`, `POST invoices/:id/match`, `POST invoices/:id/approve`, `POST invoices/:id/reject`, `POST invoices/:id/void`, `POST invoices/extract`, `POST invoices/import` |
| Attachments | `GET/POST attachments`, `GET/DELETE attachments/:id` |
| Contracts | `GET/POST contracts`, `GET contracts/expiring`, `GET/PATCH/DELETE contracts/:id`, `POST contracts/:id/activate`, `contracts/:id/renew`, `contracts/:id/terminate` |
| Recurring | `GET/POST order-templates`, `POST order-templates/run` |
| Categories | `GET/POST categories`, `GET/PATCH categories/:id`, `POST categories/:id/archive`, `GET/POST categories/:id/suppliers`, `POST categories/starter`, `POST categories/import` |
| Integrations | `POST integrations/dispatch`, `GET integrations/qbo/connect`, `GET integrations/qbo/callback`, `POST integrations/qbo/disconnect`, `GET integrations/qbo/status` |
| Analytics | `GET analytics/summary`, `GET analytics/spend`, `GET analytics/accruals`, `GET analytics/aging` |
| Payment files | `GET/POST payment-files`, `GET payment-files/:id`, `GET payment-files/:id/download`, `POST payment-files/:id/cancel`, `POST payment-files/:id/sent`, `POST payment-files/:id/items/:itemId/release` |
| Bank details | `GET/PUT suppliers/:id/bank-details`, `POST suppliers/:id/bank-details/confirm` |
| Meta | `GET meta/options`, `GET meta/entities` |
| Licence | `GET license` (ADMIN) |
| Health | `GET /api/health` |

Errors: `{ error: { code, message } }`; domain errors mapped centrally in `lib/api/helpers.ts` (400 validation, 401/403 auth, 404, 409 state, 422 domain rule).

## 7. Data model (Postgres, Drizzle)
`supplier_bank_details`, `payment_files` and `payment_file_items` (migration 0028) are the payment file tables; the rest follows. `users` (with `deactivated_at`, migration 0022), `sessions`, `suppliers`, `cost_centers`, `categories`, `category_suppliers`, `approval_rules`, `budgets`, `budget_reservations`, `requisitions`, `requisition_lines`, `approvals`, `purchase_orders`, `po_lines`, `receipts`, `receipt_lines`, `invoices`, `invoice_lines`, `invoice_approvals`, `auth_tokens`, `api_tokens`, `agent_refusals` (migration 0033), `order_templates`, `order_template_lines`, `integrations_connections`, `qbo_sync_map`, `attachments`, `contracts`, `audit_events`, `integration_events`, `llm_usage`, `rfqs`, `rfq_lines`, `rfq_suppliers`, `quotes`, `quote_lines`. All money columns are `*_minor` integers with a `currency` text column.

## 8. Quality and operations
- Vitest: 279 test files, 3498 tests against Postgres 16. A run without `TEST_REDIS_URL` and `TEST_S3_ENDPOINT` passes 3487 and skips 11 (the real-Redis and S3-mock tests). The payment file schema test needs `xmllint`. Coverage thresholds are 80 % for branches, functions, lines and statements over `src/domain`, `src/lib/services` and `src/lib/api`.
- Playwright: 86 E2E tests in 39 files (`playwright test --list`), run with `.env.e2e` (default port 3100).
- Migrations: `drizzle/0000` to `0033`, applied by `scripts/migrate.mjs` (the `migrate` service in `compose.yaml`).
- Deploy: multi-stage Dockerfile (standalone Next), `compose.yaml` with app, Postgres 16, one-shot migrate service and, behind the profile `ocr`, the OCR sidecar. CI runs typecheck, lint, migrate, unit tests with coverage (with a Redis service and `TEST_REDIS_URL`), build, Playwright and a docker job that builds the image, runs it against Redis and asserts the 429 from the shared limiter, the job `install` (`scripts/install.sh` and `scripts/demo-reset.sh` on a fresh runner), the job `mcp` (tests and build of the MCP server) and the job `replay` (`npm run replay:agent`); a pull request that touches the release workflow, the Dockerfile, `.dockerignore` or `package-lock.json` also gets a dry run of the release workflow; `claude-fix` workflow opens a fix PR on label.

## 9. Known gaps
- Several nodes: `S3_BUCKET` moves attachments to a bucket (proven against an S3 mock and unit tests only), and the dispatch run and the recurring run each take a Postgres advisory lock. The CSV directory (`INTEGRATION_CSV_DIR`) still needs one shared mount. Redis Cluster and Sentinel are not covered, and there is no switch to fail closed during a Redis outage; each node falls back to its own memory limits. Without `REDIS_URL` an IPv6 client can rotate addresses inside one /64 past the per-client limit.
- The Intuit live sandbox smoke test (`npm run test:qbo-live`, `docs/qbo-live-runbook.md`) has not been run, and production OAuth needs a public HTTPS redirect URI.
- The indexes `requisitions_auto_approved_idx`, `idempotency_keys_created_at_idx` and `requisition_client_reference_idx` are declared in `src/lib/db/schema.ts` now, but `drizzle-kit push` is still not supported on this database. A dry run still lists statements that drop `_migrations`, the sequences `rfq_number_seq` and `contract_number_seq`, several CHECK constraints, and rename or recreate foreign keys and other indexes. Apply schema changes only with `scripts/migrate.mjs`.
- The CSV connector writes files but exposes no download route.
- API tokens created before migration 0014 (`legacy:full`) still pass the null-scope routes that do not refuse tokens in code, including revoking a user's sessions. Listing, creating and changing users, sending an invitation, payment terms, payments and invoice approval refuse every token.
- Second person: the person who requested a requisition cannot approve it, and the person who entered an invoice (with or without an order) or a credit note cannot approve it; no person decides two steps of one invoice without an order. An ADMIN is bound by all of these rules. A reject is not bound by them: the requester can reject their own requisition, and the role of the current step or an ADMIN can reject an invoice they entered. An ADMIN can add a second ADMIN account in `/admin/users` and use it as the second person; no control stops that.
- An invoice entered with an API token counts as entered by the token's owner, so that user cannot approve it in a session.
- An install where only one active user holds the role that must approve (or ADMIN) cannot approve what that user requested or entered. The refusal is 403 and the message names the role ("No other active user holds the role ... add one to approve this ...").
- A row from before migration 0029 that has no recorded creator or approver (no audit row `CREATED` or `APPROVED` to fill it from) is not held by the person rules: the rule that needs the missing fact is skipped, and the audit row of the approval says `enteredByUnknown`, the one of a void `approverUnknown`.
- `POST /approvals/:id/decide` needs a signed-in session: every API token is refused, `legacy:full` included, so an agent cannot decide a requisition step.
- A `REJECTED` invoice (not a credit note) can be resubmitted, and only by the person who entered it; an ADMIN who did not enter it is refused (403), so a rejected invoice whose enterer is deactivated stays closed. A resubmit of an invoice without an order starts a new approval round: the rows of the old round are deleted and kept only in the audit row `RESUBMITTED` (`previousRound`). A resubmit of an invoice with an order sets it back to `PENDING`: it has to be matched again and then approved by a FINANCE or ADMIN user who did not enter it. The supplier, the order and the currency cannot change. A rejected credit note and a `VOIDED` one stay final: no route reopens them. The document is entered again under the same number, because the unique index on supplier and number covers only documents with no `closed_at`; two rows of one supplier can therefore show one number, one of them closed.
- An invoice with an order is rejected by FINANCE or ADMIN from `PENDING`, `MATCHED` or `EXCEPTION`, like a credit note. A reject that runs at the same moment as an approve and then a credit note on the same `MATCHED` order invoice can end in a 409, or in one request aborted by the database (code `40P01`) with a full rollback: create, approve and reject run once more, so such a request answers 500 only after a second abort; a credit note match or void is not rerun and can still answer 500. No row is left in a wrong state, and a retry works.
- A voided credit note writes one `CREDIT_NOTE_VOID` row into `CREDIT_NOTE_VOIDED-<date>.csv`. A file the books already read is not changed, so books fed by the CSV apply the row by hand. QuickBooks gets neither the note nor the void.
- A void of a credit note is refused while the credited invoice is `SCHEDULED` or in a live payment file (409), when the order quantity the note freed was invoiced again (409), and, for a note on an invoice without an order, when the budget the note returned was spent (422 `BUDGET_EXCEEDED`). A budget in another currency than the credited invoice also refuses (409). A credited invoice that was marked paid by hand with no file does not stop a void; the audit row says `creditedInvoicePaid`.
- Payment file: the "sent" mark is set by a FINANCE or ADMIN session, cannot be removed, and the app does not know what the bank did with a file. A file marked as sent cannot be cancelled. A file with no live item left stays marked and downloadable, with its bytes unchanged.
- Payment file: a single invoice is released only from a file marked as sent (409 `PAYMENT_FILE_NOT_SENT` otherwise), and not while it is `PAID`. The same FINANCE or ADMIN user can release an invoice from a file marked as sent and put it into a new file; no rule compares the two users.
- Payment file: a file that is not marked as sent can still be cancelled after a download. The confirm text of the page tells the user to mark the file as sent instead if it was already sent.
- Requisition withdraw, edit and cancel, invoice reject, void and resubmit, and the payment file "sent" and release routes are for signed-in sessions: every API token is refused, `legacy:full` included. The MCP server has no tool for them: its instructions say so, and its hints for `REJECTED` and `CANCELLED` tell the agent to hand the case to a person.
- Requisition edit: `PATCH /requisitions/:id` without `clientReference` keeps the stored value, and the API cannot clear a stored one: an explicit `null` or an empty string answers 400.
- Requisition edit and cancel: a draft made from an awarded RFQ can be edited away from the awarded quote, and cancelling an awarded requisition leaves its RFQ in `AWARDED`. After an ADMIN cancels an `APPROVED` requisition, its decided approval rows show "earlier round" on the detail page.
- A cancelled auto-approved requisition still counts toward the agent token's daily cap for 24 hours: the sum reads every requisition auto-approved by that token in the window, whatever its status.
- Invoice reads: `openMinor`, `openNetMinor` and `openGrossMinor` subtract approved credit notes, and they are 0 once the invoice is `PAID` (kind `INVOICE`). The app stores no paid amount, so a payment is all or nothing and there is no partial open amount. The aging report, the pick list and the payment export read open invoices from their own query and are unchanged.
- Credit notes are not sent to QuickBooks, and a price-only rebate on order goods cannot be entered. Returns to supplier are not built. An event type with no registered connector stays `PENDING`. Requisition and purchase order read queries still multiply quantity by price in `int4`. Matching and the prior-invoiced sum still compute the billing net rule inline.
- Payment file: one `pain.001.001.09` file for EUR, validated against the ISO 20022 XSD in tests and not sent to a bank. No second format, no other currency, no sending, no statement import. One transaction per invoice, no netting. No postal address and no BIC in the file. The creditor name is the supplier name cut to the allowed character set and 70 characters. A live file keeps the IBAN of the export moment. The app has no delete path for a stored file, and a crash between storing a file and the commit can leave a stored file that no row points to.
- Payment file and credit notes: a credit note can be approved on a `PAID` invoice that is still in a live payment file; undoing that payment returns the invoice to `SCHEDULED` at the amount of the file.
- Bank details: the IBAN check has no country length and no check that the country takes part in SEPA. The app records no blocked supplier and does no sanctions screening. No history table beyond the audit log (last four characters only). The debtor is two environment variables.
- Aging report: state of today, no history. An invoice whose tax is unknown (no stated tax and a line without a rate, on the invoice or on one of its approved credit notes): the document whose tax is unknown counts at net, the invoice cannot go into a payment file, and no route or page edits its tax data. A credit note on a paid invoice is not in the report, because the app stores no paid amount.
- Deferred procurement gaps (tax rates on requisition and order lines, returns to supplier, approval delegation and others) are listed with evidence in `ai-roadmap.md`, section "Procurement gaps outside the AI lanes".
