# Behaviour and limits in detail

This page is the exact reference for how each feature behaves at its edges. The short list of what is not built is in the [README](../README.md#known-gaps) under Known gaps; the plan is in [roadmap.md](roadmap.md).

## Integrations and QuickBooks

- QBO live sync is built: OAuth connect, encrypted rotating tokens, idempotent PO/Bill push, and revoke/expiry notifications. It is covered by stubbed tests.
- The live contract smoke (`npm run test:qbo-live`) has not been run: it needs Intuit sandbox credentials. Steps, env names and what changes for production are in [docs/qbo-live-runbook.md](qbo-live-runbook.md); the spec is [docs/qbo-live-spec.md](qbo-live-spec.md) §12. Production OAuth needs a public HTTPS redirect URI.
- An integration event whose type has no registered connector stays `PENDING` (`src/lib/integrations/dispatch.ts:85-89`), for example `CREDIT_NOTE_APPROVED` on an install with QuickBooks as the only export.

## Running several app nodes

- Several app nodes: with `S3_BUCKET` set, attachments go to an S3-compatible bucket, and the dispatch timer and the recurring-requisition run are safe on every node (one Postgres advisory lock each). That path is proven against an S3 mock and unit tests only, not against a real provider, and existing files must be copied to the bucket by hand. Still open: the CSV directory (`INTEGRATION_CSV_DIR`) needs one shared mount, because the connector appends to local files; Redis Cluster and Sentinel are not covered; there is no switch to fail closed during a Redis outage; without `REDIS_URL` the per-client limit keys on the raw address, so an IPv6 client can rotate addresses inside one /64 past it. See "Running more than one app instance" in [docs/deployment.md](deployment.md).

## Tax

- Tax rates exist on invoice lines only; requisitions and purchase orders are net, and QuickBooks receives net totals. The full list with evidence is in [docs/ai-roadmap.md](ai-roadmap.md#procurement-gaps-outside-the-ai-lanes).

## Payment files and bank details

- Payment file: one ISO 20022 `pain.001.001.09` file for EUR. The tests validate it against the ISO 20022 XSD; it has not been sent to a bank. There is no second format, no other currency, no sending and no statement import.
- Payment file: one transaction per invoice, no netting of credit notes against other invoices. The file carries no postal address and no BIC. The creditor name is the supplier name cut to the allowed character set and 70 characters.
- Payment file: a live file keeps the IBAN of the moment of the export; a later change of the bank details does not change a file already written. A file stays stored when cancelled: the app has no delete path. A crash between storing a file and the commit can leave a stored file that no row points to.
- Payment file: a credit note can be approved on a `PAID` invoice that is still in a live file, and undoing that payment returns the invoice to `SCHEDULED` at the amount of the file.
- Bank details: the IBAN check is the pattern and the mod 97 digits, with no country length and no check that the country takes part in SEPA. The app records no blocked supplier and does no sanctions screening. There is no history table beyond the audit log, which keeps the last four characters. The debtor comes from two environment variables. The IBAN is stored as plain text in the database and inside stored payment files. Confirming needs an ADMIN who is not the user who last changed the details, so an install with one ADMIN and no FINANCE user cannot confirm bank details and cannot export a payment file.
- Payment file: the "sent" mark is set by a FINANCE or ADMIN session, cannot be removed, and the app does not know what the bank did with a file. A file marked as sent cannot be cancelled. A file with no live item left stays marked and downloadable, with its bytes unchanged.
- Payment file: a single invoice is released only from a file marked as sent (409 `PAYMENT_FILE_NOT_SENT` otherwise), and not while it is `PAID`. The same FINANCE or ADMIN user can release an invoice from a file marked as sent and put it into a new file; no rule compares the two users.
- Payment file: a file that is not marked as sent can still be cancelled after a download. The confirm text of the page tells the user to mark the file as sent instead if it was already sent.

## Aging report and open amounts

- Aging report: it is the state of today, with no history. An invoice whose tax is unknown (no stated tax and a line without a rate, on the invoice or on one of its `APPROVED` credit notes): the document whose tax is unknown counts at net, and the invoice cannot go into a payment file; no route or page edits the tax data of an invoice once it is created. A credit note on a paid invoice is not in the report, because the app stores no paid amount.
- Invoice reads: `openMinor`, `openNetMinor` and `openGrossMinor` subtract approved credit notes, and they are 0 once the invoice is `PAID` (kind `INVOICE`). The app stores no paid amount, so a payment is all or nothing and there is no partial open amount. The aging report, the pick list and the payment export read open invoices from their own query and are unchanged.

## API tokens and agents

- API tokens created before migration 0014 (`legacy:full`) still pass the null-scope routes that do not refuse tokens in code, including revoking a user's sessions. Listing, creating and changing users, sending an invitation, payment terms, payments and invoice approval refuse every token.
- `POST /approvals/:id/decide` needs a signed-in session: every API token is refused, `legacy:full` included, so an agent cannot decide a requisition step.
- Requisition withdraw, edit and cancel, invoice reject, void and resubmit, and the payment file "sent" and release routes are for signed-in sessions: every API token is refused, `legacy:full` included. The MCP server has no tool for them: its instructions say so, and its hints for `REJECTED` and `CANCELLED` tell the agent to hand the case to a person.

## Second person and approval rules

- Second person: the person who requested a requisition cannot approve it, and the person who entered an invoice (with or without an order) or a credit note cannot approve it; no person decides two steps of one invoice without an order. An ADMIN is bound by all of these rules. A reject is not bound by them: the requester can reject their own requisition, and the role of the current step or an ADMIN can reject an invoice they entered. An ADMIN can add a second ADMIN account in `/admin/users` and use it as the second person; no control stops that.
- An invoice entered with an API token counts as entered by the token's owner, so that user cannot approve it in a session.
- An install where only one active user holds the role that must approve (or ADMIN) cannot approve what that user requested or entered. The refusal is 403 and the message names the role ("No other active user holds the role ... add one to approve this ...").
- A row from before migration 0029 that has no recorded creator or approver (no audit row `CREATED` or `APPROVED` to fill it from) is not held by the person rules: the rule that needs the missing fact is skipped, and the audit row of the approval says `enteredByUnknown`, the one of a void `approverUnknown`.

## Requisitions

- Requisition edit: `PATCH /requisitions/:id` without `clientReference` keeps the stored value, and the API cannot clear a stored one: an explicit `null` or an empty string answers 400.
- Requisition edit and cancel: a draft made from an awarded RFQ can be edited away from the awarded quote, and cancelling an awarded requisition leaves its RFQ in `AWARDED`. After an ADMIN cancels an `APPROVED` requisition, its decided approval rows show "earlier round" on the detail page.
- A cancelled auto-approved requisition still counts toward the agent token's daily cap for 24 hours: the sum reads every requisition auto-approved by that token in the window, whatever its status.

## Invoices: reject, resubmit

- A `REJECTED` invoice (not a credit note) can be resubmitted, and only by the person who entered it; an ADMIN who did not enter it is refused (403), so a rejected invoice whose enterer is deactivated stays closed. A resubmit starts a new approval round: the rows of the old round are deleted and kept only in the audit row `RESUBMITTED` (`previousRound`). The supplier, the order and the currency cannot change. A rejected credit note and a `VOIDED` one stay final: no route reopens them. The document is entered again under the same number, because the unique index on supplier and number covers only documents with no `closed_at`; two rows of one supplier can therefore show one number, one of them closed.
- An invoice with an order is rejected by FINANCE or ADMIN from `PENDING`, `MATCHED` or `EXCEPTION`, like a credit note. A reject that runs at the same moment as an approve and then a credit note on the same `MATCHED` order invoice can end in a 409, or in one request aborted by the database (code `40P01`, answered 500; a credit note request can be the one aborted) with a full rollback; no row is left in a wrong state, and a retry works.

## Credit notes

- A voided credit note writes one `CREDIT_NOTE_VOID` row into `CREDIT_NOTE_VOIDED-<date>.csv`. A file the books already read is not changed, so books fed by the CSV apply the row by hand. QuickBooks gets neither the note nor the void.
- A void of a credit note is refused while the credited invoice is `SCHEDULED` or in a live payment file (409), when the order quantity the note freed was invoiced again (409), and, for a note on an invoice without an order, when the budget the note returned was spent (422 `BUDGET_EXCEEDED`). A budget in another currency than the credited invoice also refuses (409). A credited invoice that was marked paid by hand with no file does not stop a void; the audit row says `creditedInvoicePaid`.
- A credit note is not sent to QuickBooks. Book the vendor credit there by hand.
- A goods credit line must carry a unit price that the credited invoice billed on that order line, so a price-only rebate on order goods cannot be entered.
- Returns to supplier are not built.

## Invoice rules

- Invoice rules: the lists are a starting point, not tax or legal advice. The EU template takes its legal rules from the VAT Directive only and leaves out the national rules of the member states. The US template is business practice only.
- Invoice rules: a rule that needs a field the app does not hold (supply date, supplier tax id, legal name, address, country) ships `OFF`, cannot be raised and gives no result.
- Invoice rules: `BLOCK` is refused for a rule that reads a field that cannot be corrected after the invoice is saved (only the issue date, due date and payment terms can be changed); the tax comparison is at most `WARN`.
- Invoice rules: credit notes are not checked. The check runs on invoices that are not yet `APPROVED`, `REJECTED` or `VOIDED`.
- Invoice rules: the active rule set is read without a lock during approval, so a rule raised at the same moment may not apply to that approval.
- Invoice rules: failed rule keys, levels and labels are shown to every role that can read the invoice; an ADMIN should write nothing into a label that other roles must not read.
- Invoice rules: the rule routes are for signed-in sessions; every API token is refused, `legacy:full` included. A new app version does not change an active set; the page only shows a notice.
- Invoice rules: no record of the rule results is kept at the moment of approval; the result is computed at each request.

## XML e-invoice import

- XML e-invoice import: XML embedded in a PDF is not read. There is no schema validation, and the import applies no invoice rule set itself; the parser reads fields and checks the shape of the file.
- XML e-invoice import: the type code must be 380 for an invoice or 381 for a credit note (a UBL file may omit it); any other code is refused.
- XML e-invoice import: the tax category code is not stored, and a category other than a plain rate (`S`, `L` or `M` with a percent above 0) leaves the rate empty. Allowances and charges on document level are not mapped, and lines with a negative net are left out; both give a warning.
- XML e-invoice import: the supplier is matched by exact name (case and outer spaces ignored) and an order only by its full id. A credit note or order line is filled only from a file line with the same description or item name; the rest are counted, not added.
- XML e-invoice import: the namespaces of child elements are not checked, and the parser is proven on the repository's own hand-written fixtures only.

## Notes for contributors

- The indexes `requisitions_auto_approved_idx`, `idempotency_keys_created_at_idx` and `requisition_client_reference_idx` are declared in `src/lib/db/schema.ts` now, but `drizzle-kit push` is still not supported on this database. A dry run still lists statements that drop `_migrations`, the sequences `rfq_number_seq` and `contract_number_seq`, several CHECK constraints, and rename or recreate foreign keys and other indexes. Apply schema changes only with `scripts/migrate.mjs`.
- Requisition and purchase order read queries still sum line products in `int4`.
- The billing net rule (amount only on SERVICE lines) has one SQL and one TypeScript definition, but matching and the prior-invoiced sum still compute it inline. The credit note sign is also written once in SQL and once in TypeScript.
