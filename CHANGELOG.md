# Changelog

All notable changes to HexProcure are documented here, grouped loosely per
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

## [0.6.0] - 2026-12-26

This release is about AI agents that buy under limits: the app shows what an agent token did, what was refused, and why a requisition went to a person. E-invoice files are now read outside the request thread. Upgrading from 0.5.0: one new migration, `0033`, adds the table `agent_refusals`. The app process gets one more thread, with up to 256 MB of JavaScript heap (not a bound on memory). Take a database dump first: migrations only go forward. Update a Compose install as in `docs/deployment.md` 9.4 and any other install as in section 8.

### Added

- **Agent activity page** at `/admin/agent-tokens/<id>`: what an agent token did and what the app refused. An ADMIN can open it for every agent token, the owner of a token for that token. An owner who is not an ADMIN now sees their own agent tokens in the list, read only.
- `GET /api/v1/auth/tokens/:id/activity`, the same data for a signed-in session.
- **Refusal records**: calls of an agent token that answer 403, 409, 422 or 429 are counted, and not shown after 90 days. Calls answered with another status, calls with a revoked or expired token and refusals of the demo mode are not recorded, and the count of rate limit refusals can be too low.
- The submit answer for an agent token with limits says why a requisition went to a person instead of being auto-approved (`autoApproval.reason`), and the audit row keeps it.
- `EINVOICE_READ_LIMIT_MS`: the longest time one e-invoice read may run (default 5000).
- `npm run replay:agent`: a scripted example of an agent under limits through the MCP server (`docs/agent-replay.md`), also run by CI. It deletes all data in its demo database.
- MCP server: the answer of `submit_requisition` for a requisition that waits for a person carries `auto_approval_reason` when the app gives one. This is version 0.4.0 of `hexprocure-mcp`. On 2026-12-26 npm has 0.3.0, which does not pass the reason on: until 0.4.0 is there, build the server from the checkout (`services/mcp`) to get it.

### Changed

- E-invoice XML and PDF files are read in a worker thread, one at a time, with a time limit and a queue. The import can now answer 400 `TIME_LIMIT`, and a second 429 `RATE_LIMITED`, without `Retry-After`, when too many files wait. A file attached to an invoice is stored with no check result when the read passes the time limit, the worker ends or the queue is full.
- Known limits of that queue: a slow file delays the reads of other users, on a host with one core a read still takes processor time from other requests, three users together can keep it full, a closed page keeps its places until its files are read, the 429 comes after the whole file was received, and the invoice page can show the check of an older file (`docs/limits.md`).
- The agent token list shows an expired token as Expired.
- Audit log answers carry the currency for purchase order rows.
- The audit log accepts only a cursor in the format it hands out; another one answers 400.
- The audit log page shows the total of a record as money in the currency of that record, and has labels for the line count, the currency, the reason and the auto-approval details, also in older rows.

## [0.5.0] - 2026-12-25

This release is about installing and checking HexProcure: an install from one command, a signed app image, Czech and German (machine translated, not read by a native speaker), a demo profile (no public demo runs) and two security fixes. Upgrading from 0.4.0:
- No new migration. Update a Compose install as in `docs/deployment.md` 9.4 and any other install as in section 8. Compose recreates the `db` container once for its new health check; the data volume stays.
- OCR no longer starts with Compose by default: an install that uses it adds `COMPOSE_PROFILES=ocr` and `INTEGRATION_OCR_URL=http://ocr:8100` to `.env`, or removes the old container (`docs/deployment.md` 9.2).
- Only if `ANTHROPIC_API_KEY` is set and `INTEGRATION_LLM_MODEL` is not: the default model is now Claude Opus 5.6, which requires 30-day data retention. With standard retention there is nothing to do. With zero data retention and no clearance for this model, no lines are proposed: turn on 30-day retention for one workspace in the Claude Console (it covers all requests of that workspace), or set `INTEGRATION_LLM_MODEL=claude-opus-5-5`.
- An invoice now takes at most 500 lines, and the purchase order PDF has another font.
- Cookies set over HTTPS now get `Secure`. After a sign-in over HTTPS, the same browser can no longer sign in at the plain HTTP address of that host, so use one address. The proxy must send `X-Forwarded-Proto: https` only for requests that reached it over HTTPS (`docs/deployment.md` section 6).

### Added

- **One-command install**: `sh scripts/install.sh` with Docker Compose. `HEXPROCURE_FIRST_ADMIN_EMAIL` and `HEXPROCURE_FIRST_ADMIN_PASSWORD` create one ADMIN at startup, only while no user exists.
- **Language switch**: each browser chooses its language in the sidebar or on the login page, stored in a cookie. `POST /api/v1/locale`. Money and dates follow the language of the page.
- **Czech and German** language packs, machine translated, not read by a native speaker.
- **Demo profile**: `compose.demo.yaml`, the switch `HEXPROCURE_DEMO=1` and `sh scripts/demo-reset.sh`, which also serves as the nightly reset. The repository has the profile; no public demo runs.
- **Release workflow**: for a `vX.Y.Z` tag (an optional suffix is allowed) it builds a signed app image for ghcr.io (linux/amd64) with two SPDX SBOM files, one of the image and one of the production npm packages. 0.5.0 is the first release with a signed image. The Compose install does not use it: it builds the app from the checkout.
- **Automated page check**: one automated scan of 44 page loads on 2026-12-23 at 1280 x 900, and a Playwright spec to repeat it. `docs/accessibility-check.md` has the result and what the scan does not cover, for example keyboard and screen reader use. New devDependency `@axe-core/playwright`.

### Changed

- The default model for invoice line extraction is Claude Opus 5.6 (was 5.5). A value of `INTEGRATION_LLM_MODEL` in your `.env` stays in force.
- OCR is the Compose profile `ocr`.
- `einvoiceCheck.source.uploadedBy` is null in an answer to an API token; a session still gets the name.
- `POST /api/v1/invoices` and resubmit answer 400 `VALIDATION` for more than 500 lines (`an invoice takes at most 500 lines`) and for a numeric `number` (`number must be a string`). An invoice stored earlier with more than 500 lines and then rejected cannot be resubmitted with all its lines.
- A damaged stored invoice rule set answers 409 (`details.rule` `INVOICE_RULES_MALFORMED`) on approve, on `GET /api/v1/invoice-rules/active` and on rule edits; the admin page offers to turn the set off or apply a template again. For maintainers: a release that makes the reading of rules stricter must migrate stored rule sets, and a downgrade has the same effect.
- The currency list of BR-CL-03 to BR-CL-05 is written in the repository (177 ISO 4217 codes) and no longer follows the Node version. ANG, BGN, CUC, HRK, SLL and ZWL are no longer in it. Stored e-invoice check results are not computed again: a file attached before the upgrade keeps its old result.
- Resubmit answers 409 `Another open document of this supplier has this number` only when the number is the cause; another uniqueness conflict in the database now answers 500.
- `drizzle-orm` and `pg` are runtime dependencies in `package.json`.
- Empty table headers and the CSV file input got names for screen readers; the row actions on the categories page are larger.

### Fixed

- The purchase order PDF prints Czech and Polish letters. It embeds the font Geist Regular (SIL Open Font License 1.1, `public/fonts/`).
- The purchase order PDF had a damaged file ID, and the macOS tool `sips` refused to open it. Now it opens. The faulty code is in every release since 0.1.0.
- BR-CO-19 in UBL looks at each header invoicing period on its own.
- An answer of the language model that did not finish normally (refusal, cut-off, schema failure) is discarded: no lines are proposed, and the draft carries the note `LLM unavailable: ...`. The request does not fail.
- Invoice create, approve and reject run once more after a database deadlock instead of answering 500.
- Resubmitting an invoice whose order has two lines with the same description no longer swaps their quantities and prices.
- A credit note says "credit note" when the person who entered it cannot approve it, and its button says "Approve credit note".
- MCP server: an unknown requisition status is printed as `unknown`; the texts on resubmit and token owner changed. No tool was added or removed. To get these changes, build the server again (`services/mcp`).
- The test setup and the Playwright suite refuse a database that is not named as a test database.
- Dependencies updated after `npm audit`, among them zod, Vite and cross-spawn; on 2026-12-24 no high or critical entry was left. Four moderate entries stay with the developer tool drizzle-kit (esbuild), and two with Vitest in `services/mcp`.

### Security

- One uploaded PDF could keep the server busy for a long time. A signed-in user who may upload a file for an invoice could do this. The PDF reader now limits the work for one file. Versions from 0.4.0 are affected: upgrade. Many uploads in a row can still slow the server (`docs/limits.md`, E-invoice checks).
- Cookies set over HTTPS now carry `Secure`. Behind a proxy this needs `X-Forwarded-Proto` (`docs/deployment.md` section 6).

## [0.4.0] - 2026-12-21

Closes the loop: an invoice can be rejected and resubmitted, a credit note rejected or
voided, a requisition withdrawn, edited, cancelled and resubmitted, and one invoice
released from a payment file marked as sent. A second person approves what one person
entered, and an ADMIN can apply invoice rule templates for
the EU, the UK and the US. Imported e-invoices are checked against 206 of the 223
EN 16931 business rules, and the XML attached to a PDF invoice is read.

Upgrading from 0.3.0: run `scripts/migrate.mjs` for migrations `0029` to `0032`, and
run `0029` and `0032` in a quiet window on a large `invoices` or `invoice_lines` table
(see `docs/deployment.md`).
The person who entered an invoice or a credit note, or requested a requisition, can
no longer approve it: an install where one user approved their own documents needs a
second user with the role. Approving or rejecting through
`POST /api/v1/approvals/:id/decide` needs a user session: every API token is refused. Clients with a closed list of statuses must add
`REJECTED`, `VOIDED` and `CANCELLED` (see Changed).

### Added

- **Invoice rules**: an ADMIN applies one of three starting lists (EU, UK, US) at `/admin/invoice-rules` or with `POST /api/v1/invoice-rules/active`, changes the level, parameters and label of each rule, compares with the shipped template, resets one rule or the set, and turns the set off. Seven routes, session only, reads FINANCE or ADMIN, writes ADMIN. Audited as `invoice_rule_set`. Migration `0031_invoice_rule_sets` (one new table). See `docs/invoice-rules.md`.
- **Rule check on invoices**: `ruleCheck` on `GET /api/v1/invoices/:id`, `POST /api/v1/invoices` and `POST /api/v1/invoices/:id/match`, a card on the invoice page, and a `BLOCK` rule stops `POST /api/v1/invoices/:id/approve` with 409 `INVOICE_RULE_BLOCK`. Credit notes are not checked.
- **Reject an invoice**: `POST /api/v1/invoices/:id/reject` with a `reason` (1 to 500 characters). An invoice without an order is rejected from `MATCHED` by the role of its current approval step or an ADMIN; an invoice with an order and a credit note are rejected from `PENDING`, `MATCHED` or `EXCEPTION` by FINANCE or ADMIN. A rejected credit note is final; a rejected invoice can be resubmitted. Session only; every API token is refused. Audited as `REJECTED`.
- **Void a credit note**: `POST /api/v1/invoices/:id/void` with a `reason`, for an `APPROVED` credit note, by FINANCE or ADMIN and not by the user recorded as its approver. The note stops counting for the credit cap, order quantities, `creditedMinor`, aging and analytics, and the budget rows it wrote are deleted. Refused while the credited invoice is `SCHEDULED` or in a live payment file, when the freed order quantity was invoiced again, and (without an order) when the returned budget was spent. Session only. Audited as `VOIDED`. The invoice page has a "Void credit note" button.
- **Second approver on an invoice without an order**: the person who entered the invoice cannot approve it, and no person decides two steps of one invoice. An ADMIN is bound by both rules. The refusal is 403 and names the role when no other active user holds it.
- **Second person on an invoice with an order, a credit note and a requisition**: the person who entered an invoice with an order or a credit note cannot approve it (403 `The person who entered an invoice cannot approve it`, or `... a credit note ...`), and the person who requested a requisition cannot approve it (403 `The person who requested a requisition cannot approve it`). An ADMIN is bound too. The requester can still reject; a reject of an invoice is not bound either. An invoice entered with an API token counts as entered by the token's owner. A row with no recorded creator skips the rule and its `APPROVED` audit row carries `enteredByUnknown`.
- **Resubmit a rejected invoice**: `POST /api/v1/invoices/:id/resubmit` (session only, no scope; FINANCE or ADMIN, and only the person who entered the invoice). The body is that of `POST /api/v1/invoices`; supplier, order and currency cannot change. An invoice without an order goes back to `MATCHED` with a new approval round from step one, one with an order to `PENDING`. The old round is kept in the audit row `RESUBMITTED` (`previousRound`) and its approval rows are deleted. The invoice page shows a link to the person who entered it. A rejected credit note stays final.
- **CSV row for a voided credit note**: record type `CREDIT_NOTE_VOID`, one row per `CREDIT_NOTE_VOIDED` event in `CREDIT_NOTE_VOIDED-<UTC date>.csv`, the same 17 columns as `CREDIT_NOTE_HEADER`, amounts positive as stored, `reference` = the credit note id and `credited_invoice` = the number of the credited invoice. An install with the CSV connector gets the rows of void events that waited as `PENDING` on the next dispatch. QuickBooks gets nothing.
- **MCP texts**: the server instructions name resubmit of a rejected invoice among the actions only a person in a signed-in session can do. The `list_invoices` text says a `REJECTED` invoice (not a credit note) can be edited and resubmitted in the app by the person who entered it, and that `VOIDED` and a rejected credit note stay final. The `get_invoice` text says `openMinor`, `openNetMinor` and `openGrossMinor` are 0 once the invoice is `PAID`.
- **MCP server**: the status filter of `list_requisitions` accepts `CANCELLED`, that of `list_invoices` accepts `REJECTED` and `VOIDED`, the hints of `get_request_status` for `REJECTED` and `CANCELLED` name what a person can do, and `submit_requisition` names the real status after an uncertain earlier attempt. A contract test compares the MCP status lists with the app.
- **Who entered and who approved**: `enteredBy`, `approvedBy`, `closedAt`, `closedBy` and `closeReason` on `GET /api/v1/invoices/:id`, and `decidedById` on each approval step. The invoice page shows them.
- **Requisition lifecycle**: `PATCH /api/v1/requisitions/:id` (the requester edits a `DRAFT` or `REJECTED` requisition, which becomes `DRAFT`), `POST /api/v1/requisitions/:id/withdraw` (the requester, from `SUBMITTED` to `DRAFT`) and `POST /api/v1/requisitions/:id/cancel` (a draft by its requester or an ADMIN, any other open requisition by an ADMIN while no purchase order is live). Session only. A new submit starts a new approval round from step one; earlier rows get `supersededAt` and show as "earlier round". A requisition with any earlier approval row is never auto-approved by an agent token. The edit page is `/requisitions/:id/edit`.
- **Payment file "sent" mark**: `POST /api/v1/payment-files/:id/sent` (FINANCE or ADMIN, no undo). A file marked as sent cannot be cancelled. `GET /api/v1/payment-files` adds `sentAt` and `liveItemCount`; the detail adds `sentByUserId` and, per item, `id`, `releasedByUserId` and `releaseReason`. The app does not know what the bank did with a file.
- **Release one invoice from a payment file**: `POST /api/v1/payment-files/:id/items/:itemId/release` with a `reason`, only from a file marked as sent. The invoice goes back to `UNPAID` and can be exported again; the file, its bytes and its totals stay as they were.
- `openNetMinor`, `openGrossMinor` and `openTaxKnown` on `GET /api/v1/invoices/:id`. `openMinor` is the net figure and equals `openNetMinor`. See Changed for what they show on a paid invoice.
- Migrations `0029_invoice_close` and `0030_requisition_lifecycle`.
- Webhook event `CREDIT_NOTE_VOIDED`.
- The payments page reads the items of all listed payment files in one query (`listPaymentFileItems`); no route, role or status code changes.
- **EN 16931 rule check of an e-invoice**: 206 of the 223 business rules of release 1.3.17 of the validation artefacts run over a UBL or CII file, with the failed rules, their level (`fatal` or `warning`), their count and up to 20 line numbers, and nothing from the file. `POST /api/v1/invoices/import` answers `validation` and `source` beside `draft` and `proposals`, and a refused file carries `details.validation` when the XML could be read. The list never blocks the save or an approval. 17 code list rules, the syntax binding rules and an XML schema check are not run; see `docs/einvoice.md`.
- **XML inside a PDF**: the import field takes a PDF of up to 10 MiB with an attached `factur-x.xml`, `zugferd-invoice.xml` or `xrechnung.xml`, read by a reader in this repository with no new dependency. Six PDF refusals (`PDF_ENCRYPTED`, `PDF_DAMAGED`, `PDF_UNSUPPORTED`, `PDF_LIMIT`, `PDF_NO_EINVOICE`, `PDF_SEVERAL_EINVOICES`) answer 400 with `details.rule`.
- **Stored file check**: an XML or PDF attached to an invoice is checked on upload from its bytes and the result is stored on the attachment (`attachments.einvoice_check`). `GET /api/v1/invoices/:id` returns `einvoiceCheck` with a `source` (`filename`, `uploadedBy`, `uploadedAt`), and the invoice page shows a card that names the file. It never blocks approval.
- **Tax category on invoice lines**: `invoice_lines.tax_category` (null or one of `S`, `Z`, `E`, `AE`, `K`, `G`, `O`, `L`, `M`, `B`), `taxCategory` on the lines of `GET /api/v1/invoices/:id`, on the body of `POST /api/v1/invoices` and of a resubmit, and on the import draft. The import draft also carries `allowanceTotalMinor` and `chargeTotalMinor`, and three warnings name the summed allowance, the summed charge and the difference of the lines to the stated net. No rule check reads the category.
- Migration `0032_einvoice_columns` (two nullable columns, no default).
- `docs/einvoice.md`, and a section "E-invoice checks" in `docs/limits.md`.

### Changed

For integrators:

- Invoice status has two new values, `REJECTED` and `VOIDED`. `VOIDED` and a rejected credit note are final; a rejected invoice can be resubmitted. List filters accept them, and a client with a closed list of invoice statuses must add them.
- Requisition status has a new value, `CANCELLED`, and the next action of `GET /api/v1/requisitions/:id/status` has a new value, `CANCELLED`. A rejected or voided invoice no longer holds a request and does not count as an invoice for the next action.
- The integration event `CREDIT_NOTE_VOIDED` is new. The webhook connector handles it and the CSV connector writes a `CREDIT_NOTE_VOID` row for it; QuickBooks gets neither the note nor the void. An install with neither connector leaves it `PENDING`.
- The person who entered an invoice or credit note can no longer approve it, the person who requested a requisition can no longer approve it, and no person decides two steps of one invoice without an order. Installs, seeds and scripts that approved as the same user must approve as another user; a one-user install cannot approve what that user entered or requested.
- `POST /api/v1/approvals/:id/decide` is session only: every API token is refused with 403, `legacy:full` included. A malformed id answers 400, and a superseded row answers 409 `This approval belongs to an earlier round`.
- `PATCH /api/v1/requisitions/:id` checks the body (400) before the requester (403), and a body without `clientReference` keeps the stored value; an explicit `null` or empty string answers 400.
- `POST /api/v1/invoices/:id/reject` and `/approve` answer 400 for a malformed id, not 500. A reject checks the session and the role before 404 and 409, takes no lock for a refusal, and an invoice with an order is rejected by FINANCE or ADMIN. `PATCH /api/v1/invoices/:id` on a rejected or voided invoice answers 409 `Terms cannot change on a rejected or voided invoice`.
- `openMinor`, `openNetMinor` and `openGrossMinor` of `GET /api/v1/invoices/:id` are now 0 when `paymentStatus` is `PAID` (kind `INVOICE`); before they ignored payments. `UNPAID` and `SCHEDULED` are unchanged, a credit note still shows null, `openTaxKnown` is unchanged and no field was added or removed. The aging report, the pick list and the payment export are unchanged.
- Approving a credit note while the credited invoice is `SCHEDULED` answers 409 `The credited invoice is in a payment file; cancel the file, release the invoice from a file marked as sent, or record the payment first`.
- A document with a `REJECTED` or `VOIDED` status no longer takes part in the unique index on supplier and number: the number can be entered again, so two rows of one supplier can show one number, one of them closed.
- A file marked as sent can no longer be cancelled (409 `PAYMENT_FILE_SENT`).
- Invoice detail labels: "Open (net)" on the invoice page and "Open amount (gross)" on the payments page.
- The confirm text of a payment file cancel tells the user to mark the file as sent instead if it was already sent.
- The reader of e-invoice XML keeps six attributes (`currencyID`, `unitCode`, `format`, `schemeID`, `listID`, `mimeCode`; `xmlns` declarations are read to check namespaces and not kept). A prefixed `currencyID` that is not the UBL attribute no longer reaches the mapper, and an element in a foreign namespace is no longer read: a file that puts invoice elements into a wrong namespace was read before and is now refused or read without them. No size, depth or count limit of the reader changed.
- `POST /api/v1/invoices` and `POST /api/v1/invoices/:id/resubmit` answer 400 `VALIDATION`, not 500, for a body that is not an object and for a field of the wrong type (see `docs/api-contract.md`). A create body has no cap on its number of lines.
- The proxy body buffer is 10 MiB plus 64 KiB for every route (`experimental.proxyClientMaxBodySize` in `next.config.ts`), so that a 10 MiB PDF import reaches its route whole. Next reads the whole declared body of a POST before any route answers, also for a 403.
- The import answers 413 for an XML over 5 MiB, a PDF over 10 MiB and a `Content-Length` over 10 MiB plus 64 KiB; the last two carry the PDF sentence. The import field of the New invoice page is named "Import e-invoice (XML), or a PDF with an XML invoice attached".

### Fixed

- The approvals inbox and the detail page list `SUBMITTED` requisitions only, with a note and Reject but no Approve on the requester's own, and "Submitted by agent" follows the last `SUBMITTED` audit row.
- `GET /api/v1/analytics/aging` answers JSON with `cache-control: no-store`, as the CSV answer did.
- The line note of an XML import or an extracted invoice says that a goods line is set to quantity 0 and a service line to amount 0.
- A payment file export fails and rolls back when a locked invoice was not loaded, and a stored file that could not be deleted after a failed export is logged by its key.

## [0.3.0] - 2026-12-18

The payment side of the loop: invoices without a purchase order, tax on invoice
lines, credit notes, payment status, an aging report and a payment file export
for EUR, plus XML e-invoice import, password reset and invitation links, user
administration and support for several app instances.

Upgrading from 0.2.0: run `scripts/migrate.mjs` for migrations `0022` to `0028`,
with the app stopped for `0026` (see `docs/deployment.md`). Creating an invoice
now needs the FINANCE or ADMIN role, and approving an invoice needs a user
session: every API token is refused.

### Added

- **Aging report**: open invoices per supplier and currency in six buckets (not due, 1 to 30, 31 to 60, 61 to 90, over 90 days past due, no due date), as `GET /api/v1/analytics/aging` (JSON, or CSV with `?format=csv`) and the page `/analytics/aging`, for FINANCE and ADMIN. State of today, no history. Read-only, no migration.
- **Supplier bank details**: one IBAN per supplier, `GET` and `PUT /api/v1/suppliers/:id/bank-details` (FINANCE or ADMIN) and `POST /api/v1/suppliers/:id/bank-details/confirm` (ADMIN, a different person than the one who changed it). Session only; every API token is refused. Audit actions `BANK_DETAILS_CHANGED` and `BANK_DETAILS_CONFIRMED` hold the last four characters only.
- **Payment file export**: `POST /api/v1/payment-files` writes an ISO 20022 `pain.001.001.09` credit transfer file in EUR for 1 to 500 open invoices; `GET /api/v1/payment-files`, `GET /api/v1/payment-files/:id`, `GET /api/v1/payment-files/:id/download` and `POST /api/v1/payment-files/:id/cancel`, and the page `/invoices/payments`. FINANCE or ADMIN, session only. The tests validate the file against the ISO 20022 XSD; it has not been sent to a bank. New variables `PAYMENT_DEBTOR_NAME` and `PAYMENT_DEBTOR_IBAN`. Migration `0028_payment_files` (three tables, one enum value): see `docs/deployment.md`. The schema test needs `xmllint`.
- **XML e-invoice import**: `POST /api/v1/invoices/import` parses UBL 2.1 Invoice and CreditNote and CII CrossIndustryInvoice XML into a draft with proposed links, and the New invoice page fills the matching form from it and attaches the XML after the save. FINANCE or ADMIN session, or a token with `invoices:write` owned by one. Nothing is written by the import. New dependency `fast-xml-parser` 5.12.1. No migration.
- **Invoices without a purchase order**: `POST /api/v1/invoices` without `purchaseOrderId` takes `currency`, `issueDate` and, per line, `description` and `costCenterId`. The invoice goes through the approval bands of its currency; the last step consumes the cost center budget of the issue month. Invoices now carry their own `currency`. Migration `0026_invoice_without_po`: stop the app, migrate, start the new build (see `docs/deployment.md`).
- **Credit notes**: `kind: "CREDIT_NOTE"` with `creditedInvoiceId` on `POST /api/v1/invoices`, matched with the new `OVER_CREDITED` exception and approved in one step. Invoice reads add `kind`, `creditedInvoiceId`, `creditedInvoiceNumber`, and the detail adds `creditedMinor` and `openMinor`. New event `CREDIT_NOTE_APPROVED` (CSV and webhook; not QuickBooks). Migration `0027_credit_notes`.
- The CSV export gains a last column, `credited_invoice`, and a record type `CREDIT_NOTE_HEADER` with positive amounts. A `PO_CREATED` or `INVOICE_APPROVED` file started before the deploy keeps the old header for that day, while new rows carry one more cell.
- **User administration**: `GET/POST /api/v1/users`, `PATCH /api/v1/users/:id` and an ADMIN page at `/admin/users` to add a user, change a role or name, and deactivate or reactivate. A role change or a deactivation revokes the user's sessions; a deactivated user cannot sign in and their API tokens stop working. The last active ADMIN cannot be demoted or deactivated. Migration `0022_user_deactivated_at`.
- **Accruals report**: received not invoiced and open commitment per supplier or cost center and currency, as `GET /api/v1/analytics/accruals` and an Accruals tab on the Analytics page (FINANCE and ADMIN). Read-only, no migration.
- **Redis rate limiting**: set `REDIS_URL` and every app node shares one budget for login, API read and API write limits. Without it nothing changes. If Redis is unreachable each node falls back to its own memory limits. Design in `docs/rate-limiting.md`; operator notes in `docs/deployment.md`, "Running more than one app instance".
- **Password reset and invitation links**: `POST /api/v1/auth/password-reset`, `/auth/password-reset/confirm`, `/auth/invitations/accept` and `POST /api/v1/users/:id/invitation` (ADMIN), pages `/forgot-password`, `/reset-password` and `/accept-invite`, and the `auth_tokens` table (migration 0024). Tokens are stored as hashes, work once, and expire after 60 minutes (reset) or 7 days (invitation). A reset ends every session of the user and keeps API tokens. At most 3 reset mails per user per hour. New variable `APP_BASE_URL`; mail needs `SMTP_URL` too.
- **S3-compatible attachment store**: set `S3_BUCKET` and `S3_REGION` (optional `S3_ENDPOINT`, `S3_FORCE_PATH_STYLE`, `S3_PREFIX`, `S3_ACCESS_KEY_ID` with `S3_SECRET_ACCESS_KEY`) and attachments go to the bucket instead of `DATA_DIR`. Local disk stays the default. Startup fails naming a missing or half-set variable. New dependency `@aws-sdk/client-s3` 3.1189.0, loaded only when `S3_BUCKET` is set. Existing files are not moved; copy each `DATA_DIR/<uuid>` to `<S3_PREFIX><uuid>`. Tested against an S3 mock, not a real provider. The CSV directory is not covered.
- **Tax on invoice lines**: `taxRateBps` per invoice line (basis points, null means unknown) and `statedTaxMinor` on `POST /api/v1/invoices`; invoice reads add `taxMinor`, `grossMinor`, `statedTaxMinor` and `taxDifferenceMinor`, and the invoice pages show them. Tax of a line is net x rate / 10000, rounded half away from zero. `totalMinor`, budgets, approval bands, matching, analytics, accruals and the QuickBooks bill stay net; the `INVOICE_APPROVED` payload adds `taxMinor` and `grossMinor`. Migration 0023.
- The CSV export gains two columns at the end, `tax_minor` and `gross_minor`, filled on `INVOICE_HEADER` rows. A file started before the deploy keeps the old header for that day (one file per UTC day and event type).
- **Invoice payment stage**: `issueDate`, `dueDate`, `paymentTermsDays`, `paidOn` and `paymentStatus` (`UNPAID`, `SCHEDULED` or `PAID`) on invoices. FINANCE and ADMIN, session only: `PATCH /api/v1/invoices/:id`, `POST` and `DELETE /api/v1/invoices/:id/payment` (APPROVED invoices only). Reads add a derived `overdue`. Audit actions `PAYMENT_TERMS_SET`, `PAYMENT_RECORDED`, `PAYMENT_REVERTED`. Migration 0025; migration 0028 adds `SCHEDULED`.
- `docs/qbo-live-runbook.md` and a preflight check for the QBO live smoke (`npm run test:qbo-live`). The smoke has not been run against a real Intuit sandbox.
- `docs/ai-roadmap.md` lists the procurement gaps that are not built, with evidence.

### Changed

- Invoices have a third payment status, `SCHEDULED`, set by a payment file export. Recording a payment is allowed from `UNPAID` and from `SCHEDULED`; undoing it gives `SCHEDULED` while the invoice is in a live file. `overdue` is now true for every approved invoice that is not `PAID` and past its due date, so it also covers a `SCHEDULED` one.
- A credit note cannot be approved while the credited invoice is `SCHEDULED`.
- XML credit note import: goods lines keep the billed unit price and take the quantity from the file, and a second note counts the file lines whose unit price differs. A matched line whose file gives no usable tax rate now shows an empty rate field, where the billed rate was kept before.
- Order invoice and credit note forms (from the extractor or the XML import): an unmatched service line starts at quantity 1 and amount 0 and is left out of the save until an amount is typed; an unmatched goods line stays at quantity 0. A service line is billed only when its quantity is above 0 and its amount is not blank or 0; a bad tax rate on a left-out service line is ignored.
- Creating an invoice needs the FINANCE or ADMIN role. This affects REQUESTER and MANAGER sessions, and tokens owned by such users.
- Approving an invoice refuses every API token, `legacy:full` included.
- Purchase order line `amountInvoicedMinor` in the API and MCP reads is now net of approved credit notes: 0 on goods lines, the billing net on service lines. `quantityInvoiced` is net of approved credit notes too, except on service lines, where it counts invoices only.
- XML (`application/xml`, `text/xml`) is an allowed attachment type on every entity. Attachment downloads are sent with `nosniff`, an ASCII fallback file name and `filename*` in UTF-8.
- A credit note line on a service order line needs `quantity` 1; any other quantity answers 400.
- The forms for an invoice or a credit note on a purchase order block the save when a typed amount cannot be read, and send nothing. Before, the amount was rounded.
- A credit note frees order quantity only when it is `APPROVED`.
- `GET /api/v1/invoices` also lists credit notes, with a positive `totalMinor`; their `paymentStatus` is null. `purchaseOrderId` can be null there and in the `INVOICE_APPROVED` payload.
- The request guard (session check, CSRF origin, rate limit) moved from `src/middleware.ts` to `src/proxy.ts`, the Next.js 16 name. It runs on the Node runtime and awaits the limiter.
- Docs: the dispatch timer does register connectors and the CSV connector writes files; older text said otherwise.
- CI job `docker` now runs the built image against a Redis service and asserts the 429 from the shared limiter (`scripts/ci-redis-smoke.sh`). Before, it built the app image without running it.

### Fixed

- `POST /api/v1/attachments` answers 400 `VALIDATION` instead of 500 when the body is not valid multipart (for example JSON), and when `entityId` is missing or not a UUID.
- The Analytics bars stay between 0 and 100 percent; a group below zero has an empty bar.
- Amounts typed on an invoice or credit note on a purchase order are read without a float.
- An approved service credit note no longer lowers `quantityInvoiced` of the order line.
- `POST /api/v1/invoices` with `amountMinor` above 2147483647 answers 400 instead of 500.
- A match that runs at the same moment as an approve can no longer overwrite the `APPROVED` status.
- Test suite: the demo-seed teardown waits for its database connections to close before it drops the scratch database.
- Dispatching the integration outbox and generating recurring requisitions are safe on several app nodes: each takes a Postgres advisory lock, so two nodes no longer drain the outbox at the same moment, and an overlapping recurring run creates no second draft for the same due template. `DispatchResult` gains `busy`. Delivery stays at least once per connector. Set `idle_in_transaction_session_timeout` above the longest dispatch run; see `docs/deployment.md`.
- List, detail, approve payload, spend analytics and accruals now use one net basis for invoice totals (`amount_minor` counts on SERVICE lines only).
- Recurring order generation skips a template whose requester is deactivated and lists it in `skipped`; it no longer creates drafts for that user. The template stays active with its run date unchanged. After the requester is reactivated, each run creates one draft and advances the date one cadence step until the date passes today, so one draft per missed period. Creating a template for a deactivated requester is refused.
- `src/lib/db/schema.ts` declares the indexes `requisitions_auto_approved_idx`, `idempotency_keys_created_at_idx` and `requisition_client_reference_idx`, so `drizzle-kit push` no longer proposes to drop them. `drizzle-kit push` is still not supported on this database; use `scripts/migrate.mjs`.
- The E2E helper `apiPost` takes its Origin from `E2E_BASE_URL`, else from `E2E_PORT` (default 3100), so `E2E_PORT` alone no longer gives a CSRF 403.

### Licence

- `ee/LICENSE` is now the HexProcure Commercial Licence, version 1.0, effective
  15 December 2026 (Licensor HEXENKRAFT s.r.o., Czech law). It replaces the
  draft text. No feature is gated yet.
- The Licensor's public key is pinned in `src/lib/license.ts`.
  `HEXPROCURE_LICENSE_PUBLIC_KEY` is no longer read; remove it from your
  environment.
- `ee/features.ts`: the planned paid feature `mcp-write-tools` (team) is
  replaced by `mcp-agent-webhooks` (business). The MCP read and write tools in
  `services/mcp` are Apache-2.0 and stay free.
- `GET /api/v1/license` returns a status (`none`, `invalid`, `expired`,
  `active`) next to the tier.

## [0.2.0] - 2026-12-15

Sourcing, contracts, categories and agent access on top of the procure-to-pay
core, plus a restyled UI and a string catalog.

### Licence

Everything outside `ee/` is licensed under the Apache License, Version 2.0, see
`LICENSE` and `NOTICE`. Up to the commit that switched the licence, the core was
published under the MIT licence, including the `v0.1.0` tag; a copy of those
versions stays available under MIT. Details:
[docs/licensing.md](docs/licensing.md).

### Added

- **Sourcing**: RFQs to up to 20 suppliers, quotes side by side with the
  lowest total and lowest line prices marked, and an award that creates a draft
  requisition
- **Contracts**: a register with dates, value, owner, notice period and the
  signed document; EXPIRING flag, dashboard card, `GET /api/v1/contracts/expiring`
  and one mail per notice deadline
- **Categories**: a two-level spend category tree with owners and preferred
  suppliers, a category on requisition, template and PO lines, starter groups,
  CSV import and spend by category tree
- **Agent tokens**: scoped API tokens, an optional auto-approve limit per order
  and per rolling 24 hours in one currency, `GET /auth/tokens/me`, and
  `Idempotency-Key` on writes. See [docs/agents.md](docs/agents.md)
- **MCP server** (`services/mcp`, stdio): an agent can read procurement state,
  draft and submit requisitions, record receipts, and work with RFQs, contracts
  and categories through the REST API
- **Audit log page** for admins with filters and agent attribution, and
  `GET /api/v1/audit-log`
- **Request status**: `GET /requisitions/:id/status` with the next action and
  the current approver
- **Locales**: every UI string in a catalog under `src/lib/i18n/`, validated
  locale packs, and a Pirate English pack as the second locale
- **Demo data**: `npm run seed:demo`
- **QuickBooks Online**: vendors are matched by DisplayName or created, and
  an event that cannot succeed is marked FAILED. Covered by stubbed tests;
  the live test against an Intuit sandbox has not been run yet
- **Optional LLM line-item extraction** for invoice intake, off unless
  `ANTHROPIC_API_KEY` is set. With the key set, invoice text leaves the
  server; see "What leaves the server when the LLM provider is on" in the
  README
- **Licence key check**: `HEXPROCURE_LICENSE` and
  `HEXPROCURE_LICENSE_PUBLIC_KEY` set the tier shown by `GET /api/v1/license`.
  No feature is gated
- **Master data**: admin pages for suppliers, cost centers, budgets and
  approval rules; a record is archived, not deleted

### Changed

- Sessions are stored server-side (migration `0009_sessions`): every user is
  logged out once on upgrade
- UI restyle: design tokens, Inter, new app shell, dashboard and login
- Next.js 16.4.5 (security advisories)

### Upgrading from 0.1.0

- **`AUTH_SECRET` is checked at startup.** It must be at least 32 characters
  and not a placeholder such as `change-me`, or the app does not start.
  Generate one with `openssl rand -hex 32`. A new secret signs every user out
- **Self-registration is closed in production** unless
  `ALLOW_SELF_REGISTRATION=true`
- **Behind a reverse proxy, set `TRUST_PROXY=true`.** Without it the
  forwarded client address is ignored and all clients share one rate limit
- **Sixteen new migrations**, `0006` to `0021`. Back up the database, then run
  `node --env-file=.env scripts/migrate.mjs`; with Docker Compose, migrations
  run before the app starts
- New optional settings are listed in `.env.example`. See
  [docs/deployment.md](docs/deployment.md)

### Known gaps

- The QuickBooks live test (`npm run test:qbo-live`) still needs Intuit sandbox
  credentials
- Rate limiting is single-instance in-memory; there is no Redis adapter yet

## [0.1.0] - 2026-08-25

First public release of the procure-to-pay core: requisition → rule-based
approval → purchase order → goods/service receipt → 2/3-way invoice matching,
with budget control, ERP/AP integrations, AI-assisted invoice intake and a full
management UI.

### Added

- **P2P core** — requisitions with line items; approval chains resolved from
  amount-band rules (half-open bands, highest-band precedence); PO generation
  guarded by row-locked budget reservation; cumulative goods receipt with
  auto-close; invoice matching (quantity / price-tolerance / over-invoice,
  amount-based variant for SERVICE lines); immutable audit trail on every state
  change
- **Auth & roles** — scrypt password hashes, HMAC-signed HttpOnly session
  cookies, REQUESTER/MANAGER/FINANCE/ADMIN matrix enforced in endpoints and UI
- **Machine API tokens** — `hxp_…` Bearer tokens (sha256 hash-at-rest, shown
  once, revocable) for unattended cron dispatch and recurring-template runs
- **Integrations outbox** — transactional event table drained through CSV
  export, HMAC-signed webhook, SMTP email notifications (log-only fallback),
  and QuickBooks Online payload mappers + rotating refresh-token connection
  store (live OAuth specced, needs Intuit sandbox credentials)
- **AI invoice intake** — PaddleOCR FastAPI sidecar (`services/ocr`), multipart
  `/invoices/extract` endpoint, labeled-total/EU-date text parser to draft
- **PO documents** — deterministic server-side PDF generation and audited
  send-to-supplier email
- **Attachments** — polymorphic upload/download/delete for requisitions, POs
  and invoices with MIME allowlist + 10 MB cap, local file store
- **SERVICE procurement** — GOODS/SERVICE line kinds flowing requisition → PO →
  matching, service acceptance receipts
- **Recurring orders** — MONTHLY/QUARTERLY/YEARLY templates with month-end
  clamping, locked due-generation endpoint for cron
- **Spend analytics** — supplier/cost-center/category/month aggregations plus
  KPI summary (FINANCE/ADMIN)
- **UI** — Coupa-inspired shell: dashboard KPIs, approval inbox with inline
  decisions, requisition form with kind picker, list pages with status pills
  and row actions (submit, PDF download, email supplier, accept services),
  attachments manager, recurring template manager, QBO status card, analytics
  page with zero-dependency CSS charts
- **Security hardening** — origin-check CSRF middleware (Bearer exempt),
  sliding-window rate limiting (auth 10/min · mutations 60/min · reads 300/min,
  env-overridable, memory-bounded), AES-256-GCM token envelope crypto with key
  rotation
- **Quality infrastructure** — 207 Vitest unit/integration tests with ≥80 %
  coverage gate on business logic; 10-spec Playwright E2E suite on a dedicated
  `hexprocure_e2e` database with deterministic seed and a mutation check that
  proves the suite can fail; CI pipeline (typecheck → lint → coverage tests →
  build → E2E → Docker image build)
- **Deployment** — multi-stage standalone Dockerfile, `compose.yaml` with
  Postgres 16 + OCR sidecar, healthchecks and persistent volumes; bare-metal
  guide with systemd/cron/nginx/TLS and a Compose variant

### Fixed

- GROUP BY errors on list/dashboard pages when joining suppliers (non-aggregated columns missing)
- Test isolation: shared truncate list now covers every schema table (API tokens, order templates, attachments, integration connections previously leaked across runs)
- Approval band boundaries: half-open ranges so €500.00 does not match two rules
- Budget TOCTOU: `SELECT … FOR UPDATE` on budget rows during PO ordering
- OCR extract: detached-call crash on the provider method, response-shape validation
- Migration journal regenerated after hand-written SQL was silently skipped by drizzle-kit on fresh databases
- nodemailer lazy-loading removed — Turbopack resolves require() statically

### Security

- Origin-check CSRF guard rejects browser mutations without a same-origin Origin header
- Per-class rate limiting returns 429 with Retry-After
- Passwords hashed with scrypt; sessions HMAC-signed with constant-time comparison; API tokens stored only as SHA-256 hashes
- gitleaks pre-commit hook active; secrets never committed (.env* ignored)

### Known gaps

- Single-currency display (EUR); money stored currency-aware
- Rate limiting is single-instance in-memory (Redis adapter door left open)
- QBO live OAuth push not wired (payload mappers ready; see docs/qbo-live-spec.md)
- Pull-based integration dispatch — schedule it with cron in production
- No payments execution; invoice approval is the end of the loop

[0.6.0]: https://github.com/maticijus/hexprocure/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/maticijus/hexprocure/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/maticijus/hexprocure/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/maticijus/hexprocure/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/maticijus/hexprocure/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/maticijus/hexprocure/releases/tag/v0.1.0
