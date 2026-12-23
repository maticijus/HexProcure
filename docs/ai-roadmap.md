# HexProcure AI Roadmap

Written 2026-10-20. Companion to `functional-spec.md` (what exists) and
`ai-lane-1-line-items.md` (the first build). Ranked by entry friction, lowest
first, the same way `_Strategy/SME-value-plays.md` ranks the supplier-risk plays.

## Principles that every idea must respect

These come from the product as shipped. An idea that breaks one of them is a
different product.

1. **Drafts, never actions.** AI output is a proposal a human confirms. The LLM never approves, orders, pays, or changes a state machine.
   This rule is about the LLM embedded in HexProcure. External agents are a different case: an agent that holds an API token acts through scoped tokens (`docs/api-contract.md`), with an operator-set per-order and daily spend limit that auto-approves small orders, the normal approval rules above it, and every write attributed to the token in the audit trail.
2. **Deterministic core stays deterministic.** Matching, budgets, approval routing, money arithmetic stay in `src/domain` with zero AI. AI feeds inputs into them or explains their outputs.
3. **Schema at the boundary.** Every LLM response is validated against a JSON schema and normalized in a pure domain function before anything else touches it. Free text from the model is display-only.
4. **Documents are untrusted input.** Invoice text, supplier emails and attachments can contain injected instructions. Prompts put them in a data role, structured outputs constrain what comes back, and the model is never given a tool that changes state.
5. **Opt-in and provider-agnostic.** No LLM call happens unless the operator configures a provider. The provider sits behind one interface (`LlmProvider`, like `OcrProvider`) so the hosted Claude API and a self-hosted model are interchangeable. The README states plainly which data leaves the box when a hosted provider is on.
6. **Cost is bounded and visible.** Per-call token caps, prompt caching for the stable system prompt, and a usage log row per call so the operator can see spend.

## The ranked list

### 1. Invoice line-item extraction (first lane, shipped)
**Pain.** Header extraction returns number, date, total and VAT ID only; finance retypes every line, which is where the matching value is. Lines now come from the LLM when `ANTHROPIC_API_KEY` is set (`linesSource: "llm"`); otherwise `linesSource` is `"none"`.
**What.** Given OCR text and the PO's lines, return structured invoice lines (description, quantity, unit price in minor units, suggested `poLineId`, confidence). Human reviews, saves, and the existing 2/3-way match runs.
**Why first.** Pipeline, UI slot, review pattern and audit all exist. Pure additive. One provider interface unlocks every other item below.
**Friction.** Low. Needs one API key.

### 2. Exception triage copilot
**Pain.** `EXCEPTION` invoices show codes (`PRICE_MISMATCH`, `OVER_INVOICED`). Finance still has to work out what happened and what to do.
**What.** For each exception, a one-paragraph plain-language explanation and a suggested resolution from a fixed menu (accept variance within tolerance, request credit note, wait for receipt, split invoice, reject). Inputs are the deterministic exception list, PO, receipts and prior invoices. Output is text plus an enum; the human picks.
**Friction.** Low. Reads existing data, writes nothing.

### 3. Requisition drafting from free text
**Pain.** Requesters do not know supplier IDs, cost centers or unit prices.
**What.** "Three 27-inch monitors for the Brno office" becomes a DRAFT requisition: supplier suggested from past POs with similar lines, cost center from the requester's history, lines with prices copied from the last PO for the same description. Model proposes, deterministic lookups fill IDs, user edits and submits.
**Friction.** Low to medium. Needs a small retrieval step over past PO lines (Postgres full-text or trigram is enough; no vector DB).

### 4. Spend categorisation
**Pain.** Analytics groups by supplier, cost center and month. The API contract promises `category` and it does not exist because nobody categorises lines.
**Status.** The manual category model now exists: a two-level tree, `category_id` on requisition, order-template and PO lines, preferred suppliers per category, and `groupBy=category` in analytics. LLM classification remains a later lane.
**What.** Classify each uncategorised PO line description into the existing category tree and propose it for human confirmation. Batch job, cached per normalised description, result written to `po_lines.category_id`. Unlocks savings analysis and the risk work below.
**Friction.** Medium. Needs a migration and a backfill job; Message Batches API halves the cost.

### 5. Duplicate and near-duplicate invoice detection
**Pain.** Same invoice arriving twice (email and portal, or resent after a dispute) is the classic SMB double payment.
**What.** Deterministic first: same supplier plus same number is already unique; add same supplier plus same total within 7 days as a warning. LLM second: compare OCR text of a new invoice against candidates and return `duplicate | revision | distinct` with reasoning. Surface as an exception code `POSSIBLE_DUPLICATE` the human clears.
**Friction.** Medium. Mostly deterministic; the LLM step is small.

### 6. Supplier screening and master-data hygiene
**Pain.** From `_Strategy/SME-value-plays.md` plays #2 and #3: SMEs must evidence sanctions screening for banks and auditors, and dirty vendor masters break everything downstream.
**What.** On supplier create and nightly: VIES VAT validation, GLEIF lookup, OpenSanctions fuzzy match. LLM adjudicates ambiguous hits ("is this Müller GmbH our Müller GmbH?") and drafts the audit note; the deterministic part writes a timestamped evidence row. Dedupe suggestions for near-identical supplier names.
**Friction.** Medium. External free APIs, new tables, a scheduler (the dispatch loop already needs one).

### 7. Policy anomaly flags on requisitions
**Pain.** Approval bands are gamed by splitting orders; prices drift up unnoticed; new suppliers appear without review.
**What.** At submit time, deterministic signals (same requester, same supplier, several requisitions just under a band boundary within 14 days; unit price more than 20 % above the trailing median for that description; first order with a supplier). LLM writes the one-line note the approver sees. Nothing blocks; the approver gets context.
**Friction.** Medium. Depends on #4 for good price comparisons.

### 8. Email-in invoice intake
**Pain.** Invoices arrive by email; someone downloads and uploads them.
**What.** IMAP poll of a dedicated mailbox, attachments go through `/invoices/extract`, drafts land in a review queue. The LLM step is #1; this item is plumbing.
**Friction.** Medium. Mail credentials, an inbox state table, and the same scheduler as #6.

### 9. Natural-language analytics
**Pain.** "How much did we spend with Alza last quarter" needs a developer today.
**What.** Question becomes a call to the existing analytics service with validated parameters (not generated SQL). Small, safe, and limited to what the analytics layer already exposes.
**Friction.** Low technically, low value until #4 gives it categories. Keep for later.

### 10. Supplier risk monitoring (play #4 of the strategy doc)
**Pain.** Insolvency, sanction or disaster hits a supplier and the SMB finds out weeks later.
**What.** GDACS disaster alerts geocoded to supplier addresses, news classification into the 43-incident taxonomy in `_Library`, weekly digest. A separate product surface that shares the supplier table and the screening evidence from #6.
**Friction.** High. Entity disambiguation and noise control are real work; do #6 first.

## Sequencing

```text
Lane 1  line-item extraction        (shipped)  establishes LlmProvider, usage log, review UI pattern
Lane 2  exception triage            (planned)  reuses provider, read-only
Lane 3  requisition drafting                   reuses provider, adds retrieval over PO lines
Lane 4  spend categorisation                   migration + batch job; unlocks 7 and 9
Lane 5  duplicate detection                    small
Lane 6  supplier screening                     external APIs, scheduler
Lanes 7-10 after the above
```

Only lane 1 exists in code. Lanes 2 to 5 have feature ids in `ee/features.ts` (`ai-triage`, `ai-duplicates` as team; `ai-drafting`, `ai-categorisation`, `ai-anomaly` as business). They are mapped to tiers but not gated anywhere: `isFeatureEnabled` is not called in `src/`, and `ee/` holds no AI code. Lane 1 is not licence-gated.

## Procurement gaps outside the AI lanes

What a small procurement team still lacks, checked against the code on the December 2026 integration branch. These are not AI lanes. Each row names the evidence in code and why it is deferred.

### Shipped in December 2026

- Redis-backed rate limiting, switched on with `REDIS_URL` (`src/lib/api/redis-limiter.ts`, design in [rate-limiting.md](rate-limiting.md)). Without `REDIS_URL` limits stay in memory per process.
- A QBO live smoke runbook, [qbo-live-runbook.md](qbo-live-runbook.md), and a preflight check in `src/lib/integrations/qbo-live-preflight.ts`. The smoke itself has not been run: no Intuit sandbox credentials exist yet.
- User administration: `GET/POST /api/v1/users`, `PATCH /api/v1/users/:id` and an ADMIN page at `/admin/users` (migration `0022_user_deactivated_at`).
- Password reset by email and invitation links: `POST /api/v1/auth/password-reset`, `/auth/password-reset/confirm`, `/auth/invitations/accept`, `POST /api/v1/users/:id/invitation`, pages `/forgot-password`, `/reset-password`, `/accept-invite`, token table `auth_tokens` (migration `0024_auth_tokens`, code in `src/lib/services/auth-tokens.ts`). Needs `SMTP_URL` and `APP_BASE_URL`.
- Object storage for attachments: `S3_BUCKET` and the other `S3_*` variables select `src/lib/storage/s3-file-store.ts` (chosen in `create-file-store.ts`); local disk stays the default. Run against an S3 mock and unit tests only, not a real provider.
- One-node-at-a-time dispatch and recurring runs: Postgres advisory locks in `src/lib/integrations/dispatch.ts` and `src/lib/services/recurring.ts`. No migration.
- Tax on invoice lines: `invoice_lines.tax_rate_bps` and `invoices.stated_tax_minor` (migration `0023_invoice_tax`), per-line tax in `Money.taxAt` (`src/domain/money.ts`), stated-versus-computed difference on the invoice. Net stays the basis for budgets, approval bands, matching, analytics, accruals and the QuickBooks bill.
- Payment stage on invoices: issue date, due date, terms, paid date and `UNPAID`, `SCHEDULED` or `PAID` status (FINANCE or ADMIN record payments; a payment file export sets `SCHEDULED`) (migration `0025_invoice_payment`, `SCHEDULED` from `0028_payment_files`, code in `src/lib/services/p2p/invoice-payment.ts`); overdue is derived.
- A received-not-invoiced and open-commitment report: `GET /api/v1/analytics/accruals` and the Accruals tab on the Analytics page. Read-only, no migration.
- Invoices without a purchase order, with cost center coding per line, approval steps and budget consumption (migration `0026_invoice_without_po`, code in `src/lib/services/p2p/invoices.ts`).
- Credit notes against an approved invoice (migration `0027_credit_notes`, caps in `src/domain/credit-note.ts`).
- Aging report: `GET /api/v1/analytics/aging` with CSV and the page `/analytics/aging`. Read-only, no migration.
- Supplier bank details and a payment file export in `pain.001.001.09` for EUR, with a third payment status `SCHEDULED` (migration `0028_payment_files`, see row 4 below).

### Deferred

| # | Gap | Evidence | Reason deferred |
|---|---|---|---|
| 1 | Password reset by email and invitation links | built, see "Shipped in December 2026"; evidence `src/app/api/v1/auth/password-reset/route.ts`, `src/lib/services/auth-tokens.ts`, `drizzle/0024_auth_tokens.sql` | Nothing left in this row. Known: the `USER_INVITED` audit row is written after the mail send, outside the issuing transaction |
| 2 | Requisition withdraw, edit and resubmit after rejection, cancel | Built: `withdrawRequisition`, `editRequisition` and `cancelRequisition` in `src/lib/services/p2p/requisition-lifecycle.ts`, the rules in `src/domain/requisition-lifecycle.ts`, routes `PATCH /requisitions/:id`, `POST /requisitions/:id/withdraw` and `POST /requisitions/:id/cancel` under `src/app/api/v1/requisitions/[id]/`, the edit page `src/app/(app)/requisitions/[id]/edit/page.tsx`, `drizzle/0030_requisition_lifecycle.sql` (status `CANCELLED`, `approvals.superseded_at`). Left: the three routes are session only and the MCP server has no tool for them (its status filter and its hints name `REJECTED` and `CANCELLED`); a draft made from an awarded RFQ can be edited away from the awarded quote and a cancelled awarded requisition leaves its RFQ `AWARDED`; a cancelled auto-approved requisition still counts toward the agent daily cap for 24 hours | The three transitions and their rules are done; the left items are listed in the README Known gaps |
| 3 | Invoices without a purchase order (rent, utilities, subscriptions) | Built: `createWithoutOrder` and `approveStep` in `src/lib/services/p2p/invoices.ts`, table `invoice_approvals`, `drizzle/0026_invoice_without_po.sql`; reject in `src/lib/services/p2p/invoice-reject.ts` (status `REJECTED`; a rejected invoice can be edited and resubmitted by the person who entered it, in `src/lib/services/p2p/invoice-resubmit.ts`); the person rules (`stepDecision`, `mayReject`) in `src/domain/invoice-approval.ts`: the person who entered the invoice cannot approve it and no person decides two steps; `drizzle/0029_invoice_close.sql` (`created_by_user_id`, `approved_by_user_id`, closed columns). Left: no API token can create one; a one-user install cannot approve what that user entered; rows from before 0029 with no recorded creator or approver skip the person rules; a reject and a resubmit are session only | The second person rule covers invoices with and without an order and credit notes; an invoice with an order and a credit note keep one FINANCE or ADMIN approval, an invoice with an order can be rejected by FINANCE or ADMIN from `PENDING`, `MATCHED` or `EXCEPTION` |
| 4 | Payment stage: payment file export, aging | Built: due date, terms, paid date and `UNPAID`, `SCHEDULED` or `PAID` (`src/lib/services/p2p/invoice-payment.ts`, `drizzle/0025_invoice_payment.sql`); aging report (`src/domain/payables.ts`, `src/lib/services/payables.ts`, `src/app/api/v1/analytics/aging/route.ts`); supplier bank details with a second-person confirmation (`src/lib/services/supplier-bank-details.ts`, `src/domain/iban.ts`); `pain.001.001.09` builder (`src/domain/pain001.ts`, `src/domain/sepa-text.ts`, schema test `src/lib/payments/pain001-xsd.test.ts`); payment file export, download and cancel (`src/lib/services/payment-files.ts`, `src/app/api/v1/payment-files/`, `drizzle/0028_payment_files.sql`); the "sent" mark (`markPaymentFileSent`, `POST /payment-files/:id/sent`) and the release of one invoice from a file marked as sent (`releasePaymentFileItem`, `POST /payment-files/:id/items/:itemId/release`), columns from `drizzle/0029_invoice_close.sql`. Left: the file has not been sent to a bank, and the app does not know what the bank did with a file (the mark is set by a person and cannot be removed); an unmarked file can still be cancelled after a download; no second format, no other currency, no sending, no statement import; no netting; no BIC or postal address; no sanctions screening or blocked supplier; no IBAN history beyond the audit log; no aging history | Waits for a decision: a test of the file with a bank, sending, statement import |
| 5 | Tax on requisition and order lines | Built on invoice lines only: `invoice_lines.tax_rate_bps`, `invoices.stated_tax_minor`, `Money.taxAt`. Left: `requisition_lines`, `po_lines`, order-template lines and quote lines have no rate; the PO PDF, budgets and approval bands are net; QuickBooks receives net totals | Rates on order lines add forms, the PO PDF, the MCP tools and the template copy; wait for a later run |
| 6 | Structured e-invoice intake | Built: `src/lib/einvoice/xml-tree.ts`, `src/domain/einvoice.ts`, `src/lib/services/einvoice-import.ts`, `src/app/api/v1/invoices/import/route.ts`; UBL 2.1 Invoice and CreditNote and CII CrossIndustryInvoice XML, also attached to a PDF, into a draft; the tax category of a line is stored, and 206 of the 223 EN 16931 business rules run over the file. Left: no schema validation; document-level allowances and charges come as totals with a warning, not as lines | The rest waits for real files; the gaps are listed in the README. The import applies no invoice rule set; rules run on the saved invoice (`docs/invoice-rules.md`) |
| 7 | Email-in invoice intake | none; already item 8 above | Needs mailbox credentials and the scheduler; unchanged priority |
| 8 | Approval delegation, out-of-office substitute, reminders, escalation | `approval_rules` has `approver_role` only; no reminder job for approvals | Needs reminder-job semantics; the dispatch and recurring runs are now lock-guarded, a reminder job would need the same |
| 9 | Approval routing by cost center, category or named approver | rules are amount bands by role (`approval_rules`) | Rule model redesign and migration |
| 10 | Purchase order changes after issue (amend, revision number, partial cancel) | PO lines are written once in `src/lib/services/p2p/purchase-orders.ts` | Interacts with budget reservations and matching; large |
| 11 | Returns to supplier and credit notes | Credit notes built: `src/domain/credit-note.ts`, `createCreditNote` in `src/lib/services/p2p/credit-notes.ts`, `drizzle/0027_credit_notes.sql`; reject (`rejectInvoice` in `src/lib/services/p2p/invoice-reject.ts`) and void (`voidCreditNote`, `POST /invoices/:id/void`, `src/domain/credit-note-void.ts`, event `CREDIT_NOTE_VOIDED`). Left: no returns to supplier, no QuickBooks vendor credit (`src/lib/integrations/qbo-connector.ts`), no price-only rebate on order goods; a voided note that already left through the CSV connector is not reversed there; the void is a new row (the CSV connector writes a `CREDIT_NOTE_VOID` row into `CREDIT_NOTE_VOIDED-<date>.csv` for the void, QuickBooks gets nothing); the void is refused while the credited invoice is in a live payment file, when the freed order quantity was invoiced again and when the returned budget was spent | Returns need their own documents on the receipt side |
| 12 | Delivery details: ship-to address, needed-by date, late-delivery alert | no such column on requisitions or purchase orders | Migration, forms and PO PDF; medium, no blocker, lost on priority |
| 13 | Item catalog and supplier price lists | no catalog table | Depends on categories and contracts settling first |
| 14 | Contract to PO link and spend against contract value | purchase orders carry no contract reference | Medium; follows the catalog decision |
| 15 | Supplier onboarding: tax id, bank details, documents with expiry, approval of new suppliers, scorecard | `suppliers` has id, name, email, archived_at; bank details are built in `supplier_bank_details` (see row 4); tax id (rules that read it ship `OFF`, see `docs/invoice-rules.md`), documents with expiry, approval of new suppliers and scorecard are not | Overlaps item 6 above (screening); plan them together |
| 16 | Budget depth: yearly and project budgets, check at requisition submit, transfers | budgets are monthly per cost center, reserved at PO | Changes the budget guard; needs founder input on the model |
| 17 | Consolidated analytics across currencies | totals are per currency by design | Needs an FX rate source and a rounding policy |
| 18 | Downloads: CSV or XLSX for lists, analytics and the audit log | `text/csv` appears only as an upload type for admin imports; no route returns it | Small but touches every list page; batch it as one lane later |
| 19 | Notifications beyond email (in-app, chat tools, approve from mail) | only the email connector | Lower value than items 1 to 4 |
| 20 | Two-factor login; SSO (OIDC) | none; SSO is mapped to the Business tier in `ee/features.ts` | SSO is a paid-tier decision in `ee/`, which this run may not touch |
| 21 | Several legal entities in one install | single organisation, no entity column | Large; no customer asked |
| 22 | Multi-node leftovers after Redis: shared CSV directory | Built: S3 attachment store (`src/lib/storage/s3-file-store.ts`), advisory lock on dispatch and on the recurring run. Left: the CSV connector appends to local files (`src/lib/integrations/csv.ts`), so all nodes need one shared mount; S3 has no append | The S3 store has no real-provider run yet; the CSV directory needs a different sink to move off a mount |
| 23 | Redis Cluster or Sentinel, and an operator switch for fail-closed limits | not built; on a Redis outage each node falls back to its own in-memory limits | Build when an operator asks; the fallback is the recorded default |
| 24 | First real QBO sandbox run and Intuit production app review | no credentials exist | Blocked on the founder creating an Intuit developer account |
| 25 | A `hexprocure` gate in `~/bin/ship` (`mac-ci`) | `~/bin/ship` has no case for this repo | Founder tooling outside the repo; only needed if the founder picks `mac-ci` as the gate |
| 26 | Stock and inventory | none | Outside procure-to-pay; no plan |
| 27 | Supplier portal, e-signature, auctions | stated out of scope in the functional spec | Unchanged |
| 28 | Role check on invoice creation | Built: `createInvoice` requires FINANCE or ADMIN (`src/lib/services/p2p/invoices.ts`) | Nothing left in this row |
| 29 | Match versus approve race | Fixed: `writeMatchResult` updates only an invoice that is not `APPROVED` (`src/lib/services/p2p/invoices.ts`) | Nothing left in this row |
| 30 | int4 products in read queries | requisition and purchase order read queries multiply quantity by price in `int4` (`src/lib/services/reads.ts`); the invoice reads use a bigint cast | Overflow needs a very large line; depends on the create guards |
| 31 | One definition of the billing net rule | Built: `BILLING_NET` (`src/lib/services/p2p/shared.ts`) and `billingNetMinor` (`src/domain/invoice-tax.ts`). Left: `src/domain/matching.ts` and the prior-invoiced sum in `invoices.ts` still compute it inline | Refactor when the next change touches it |
| 32 | IPv6 rate-limit key without Redis | without `REDIS_URL` the per-client limit keys on the raw address, so an IPv6 client can rotate addresses inside one /64 (login behaves the same) | Set `REDIS_URL`; the reset mail cap per user does not depend on it |
| 33 | `legacy:full` API tokens | tokens created before migration 0014 pass the null-scope routes that do not refuse tokens in code (`tokenAllows` in `src/domain/scopes.ts` returns true for `legacy:full` first), including revoking a user's sessions. Listing, creating and changing users, sending an invitation, payment terms, payments and invoice approval refuse every token | Revoke and re-issue old tokens with explicit scopes; a code change is a separate task |
| 34 | Invoice rules: percentage tolerance | `toleranceMinor` is an amount in minor units (`src/domain/invoice-rules/checks.ts`) | A percentage needs a decision on which base it applies to |
| 35 | Invoice rules: turn an invoice back to the supplier with a reason | a `BLOCK` rule stops approval; the person corrects the due date or issue date, or an ADMIN lowers the rule | Needs a supplier-facing flow |
| 36 | Invoice rules: rule sets per supplier group, and a rule set chosen by the supplier's country | one active set for the install (`invoice_rule_sets`, one active row) | Needs the supplier country field and a model for several sets |
| 37 | Invoice rules: a rule limited to a kind of invoice | a rule applies to every invoice that is not a credit note | Needs a kind or category on the rule |
| 38 | Invoice rules: a rule list a supplier can read | the list is for FINANCE and ADMIN; labels are shown to every role that reads an invoice | Needs a supplier portal (item 27) |
| 39 | Invoice rules: a record of the rule results at the moment of approval | `ruleCheck` is computed at each request and nothing is stored; the audit rows record changes to the rule set only | Needs a table and a migration |
| 40 | Invoice rules: the supplier, company and invoice fields of the kept plan | `suppliers` has id, name, email, archived_at; no supply date, tax id, legal name, address or country is held; the 11 template rules that need them ship `OFF` | Own table for supplier tax data, forms, import mapping and a migration; plan with item 15 |

## Provider and model

Default provider is the Claude API through `@anthropic-ai/sdk`, model `claude-opus-5-6` (configurable). Structured outputs via `output_config.format` request JSON that follows the schema; a refusal, a cut-off answer or a schema failure can break that, so the provider accepts only an answer with stop reason `end_turn`. No thinking parameter is set in code. Effort is `low` for extraction (shipped) and planned as `low` for classification and `medium` for triage text. Prompt caching (`cache_control`) is set on the system prompt only. The key is `ANTHROPIC_API_KEY`, the model override is `INTEGRATION_LLM_MODEL`, and every call is logged to the `llm_usage` table. A self-hosted provider (OpenAI-compatible endpoint such as Ollama or vLLM) is a second implementation of the same interface for operators who must keep documents in-house; it is not in lane 1.

## Open decisions for the founder

- Hosted Claude API as default (documents leave the server, 30-day retention on Anthropic's side) versus self-hosted only. Recommendation: hosted default, self-hosted later, both behind the same interface.
- Which category tree for #4 (UNSPSC trimmed, or a custom 30-item list).
- Whether HexProcure joins the HEXENKRAFT vault and brand set, or stays a standalone open-source project.
