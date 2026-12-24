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
- An ADMIN can mint an agent token owned by a FINANCE user or another ADMIN, enter an invoice with an order through that token and approve it in their own session, because the invoice counts as entered by the token's owner; no control stops that.
- An install where only one active user holds the role that must approve (or ADMIN) cannot approve what that user requested or entered. The refusal is 403 and the message names the role ("No other active user holds the role ... add one to approve this ...").
- A row from before migration 0029 that has no recorded creator or approver (no audit row `CREATED` or `APPROVED` to fill it from) is not held by the person rules: the rule that needs the missing fact is skipped, and the audit row of the approval says `enteredByUnknown`, the one of a void `approverUnknown`.

## Requisitions

- Requisition edit: `PATCH /requisitions/:id` without `clientReference` keeps the stored value, and the API cannot clear a stored one: an explicit `null` or an empty string answers 400.
- Requisition edit and cancel: a draft made from an awarded RFQ can be edited away from the awarded quote, and cancelling an awarded requisition leaves its RFQ in `AWARDED`. After an ADMIN cancels an `APPROVED` requisition, its decided approval rows show "earlier round" on the detail page.
- A cancelled auto-approved requisition still counts toward the agent token's daily cap for 24 hours: the sum reads every requisition auto-approved by that token in the window, whatever its status.

## Invoices: reject, resubmit

- A `REJECTED` invoice (not a credit note) can be resubmitted, and only by the person who entered it; an ADMIN who did not enter it is refused (403), so a rejected invoice whose enterer is deactivated stays closed. A resubmit of an invoice without an order starts a new approval round: the rows of the old round are deleted and kept only in the audit row `RESUBMITTED` (`previousRound`). A resubmit of an invoice with an order sets it back to `PENDING`: it has to be matched again and then approved by a FINANCE or ADMIN user who did not enter it. The supplier, the order and the currency cannot change. A rejected credit note and a `VOIDED` one stay final: no route reopens them. The document is entered again under the same number, because the unique index on supplier and number covers only documents with no `closed_at`; two rows of one supplier can therefore show one number, one of them closed.
- An invoice with an order is rejected by FINANCE or ADMIN from `PENDING`, `MATCHED` or `EXCEPTION`, like a credit note. A reject that runs at the same moment as an approve and then a credit note on the same `MATCHED` order invoice can end in a 409, or in one request aborted by the database (code `40P01`) with a full rollback: create, approve and reject run once more, so such a request answers 500 only after a second abort; a credit note match or void is not rerun and can still answer 500. No row is left in a wrong state, and a retry works.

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

- XML e-invoice import: the import reads a bare XML file or the XML attached to a PDF, and it applies no invoice rule set itself; the rule list of the file is shown beside the draft and never stops the save. What is read and what is not checked is on [einvoice.md](einvoice.md).
- XML e-invoice import: the type code must be 380 for an invoice or 381 for a credit note (a UBL file may omit it); any other code is refused.
- XML e-invoice import: the tax category code is stored on the invoice line when it is one of `S`, `Z`, `E`, `AE`, `K`, `G`, `O`, `L`, `M` or `B`, and null otherwise. A category other than a plain rate (`S`, `L` or `M` with a percent above 0) leaves the rate empty and gives a warning. No rule check reads the stored category. Lines with a negative net are left out with a warning.
- XML e-invoice import: allowances and charges on document level are not entered. The draft carries their sums (`allowanceTotalMinor`, `chargeTotalMinor`) and a warning names each sum; when the lines do not add up to the stated net, a warning names the difference.
- XML e-invoice import: the supplier is matched by exact name (case and outer spaces ignored) and an order only by its full id. A credit note or order line is filled only from a file line with the same description or item name; the rest are counted, not added.
- XML e-invoice import: a file with no lines is refused (`NO_LINES`) with the rule list and no draft, so a PDF whose attached XML has no invoice lines gets no draft.
- XML e-invoice import: the import reads a `currencyID` only as the plain attribute of the UBL file; a prefixed `currencyID` no longer reaches the mapper. An element in a namespace that is not one of the syntax is no longer read (it is counted in the result).
- XML e-invoice import: a PDF is taken only when exactly one attachment has one of the three known names (`factur-x.xml`, `zugferd-invoice.xml`, `xrechnung.xml`, compared without case; the exact spelling `ZUGFeRD-invoice.xml` is not a known name, while other case forms of `zugferd-invoice.xml` are). A PDF with an XML under another name answers `PDF_NO_EINVOICE`, which points to the invoice file field (OCR intake). The PDF metadata is not read and not required.
- XML e-invoice import: the bytes decide the container, so a PDF named `.xml` is read as a PDF by the server up to 10 MiB, while the browser pre-check of the page picks the size cap from the declared type or the name and stops it above 5 MiB.

## E-invoice checks

- E-invoice checks: 206 of the 223 business rules of release 1.3.17 run. The 17 code list rules are not run (named on [einvoice.md](einvoice.md#which-rules-run)), and the syntax binding rules and an XML schema are not run.
- E-invoice checks: the code and the rule files of release 1.3.17 test these places as follows. CII BR-CO-18: the rule file tests, for each invoice line, that the file has a VAT breakdown, so a file with no lines is not tested; the code fires when the file has no VAT breakdown, also when it has no lines. UBL BR-DEC-13 and BR-DEC-15: the rule file counts the digits after the decimal point (at most 2) of a tax amount whose currencyID equals a child element of that same amount; the code fires on a VAT total (BT-110 or BT-111) that is not equal to itself rounded to two decimals. BR-17: the rule file and the code both fire on a payee that equals the seller (same name or identifier). CII category sums: the rule file compares the taxable amount of BR-S-08, BR-O-08, BR-IG-08 and BR-IP-08 exactly and that of the other categories with a slack of 1, and the code does the same.
- E-invoice checks: in release 1.3.17 the CII file checks category `M` (IPSI) under the ids BR-IG and category `L` (IGIC) under the ids BR-IP, the reverse of the UBL file. This code keys them by category code: category `L` gives BR-IG and category `M` gives BR-IP, in both syntaxes.
- E-invoice checks: the code rules use lists written in this repository. The currency list of BR-CL-03, BR-CL-04 and BR-CL-05 holds 177 ISO 4217 codes, was written on 2026-12-23 and does not change with the Node version. The rule file of release 1.3.17 has the same 177 codes and CNH, which is not on ISO 4217 list one (published 2026-09-17). XAD is on that ISO list, but neither in the rule file nor here. ANG, BGN, CUC, HRK, SLL and ZWL are withdrawn in ISO 4217 and are not in the list. A currency code outside the list gives a finding under the rule that reads it, whatever the date of the invoice.
- E-invoice checks: BR-CL-06 checks the VAT date code of the header only: the description code of the header invoicing period in UBL, and the `ram:DueDateTypeCode` of the header tax breakdown in CII. The rule file of release 1.3.17 tests these codes on a line as well, so a line-level code outside the list gives no BR-CL-06 finding here. The date codes and media types follow release 1.2.3 of the artefacts (Apache License 2.0). An empty code counts as outside its list.
- E-invoice checks: BR-CO-19 in UBL looks at each header invoicing period on its own and wants a start date, an end date or a description code in that same period; in CII only a start date or an end date counts. The UBL test in the rule file of release 1.3.17 reads the same, but the rule file also applies it to an invoicing period inside a `cac:SubInvoiceLine`, which this code does not read, so an empty period there gives no BR-CO-19 finding here.
- E-invoice checks: in CII, the charge indicator `0` counts as `false` and `1` as `true`, and white space around the value is removed first. The rule file of release 1.3.17 runs BR-33 and BR-CO-21 only for the text `false`, and BR-38 and BR-CO-22 only for the text `true`. A document level allowance with the indicator `0`, the amount 5.00, the VAT category `S` and neither a reason nor a reason code therefore gives BR-33 and BR-CO-21 here, but not in the rule file.
- E-invoice checks: BR-IC-11 in UBL (category `K`): when there is no delivery date, the code wants an invoicing period with a start date, an end date or a description code. The test in the rule file of release 1.3.17 is met by an invoicing period with any child element. For a period that holds only a description text, the code therefore gives BR-IC-11 and the rule file does not; BR-CO-19 is not met in either.
- E-invoice checks: in CII, the code reads the header invoicing period from the `udt:DateTimeString` inside `ram:StartDateTime` or `ram:EndDateTime`, while the BR-CO-19 and BR-IC-11 tests in the rule file of release 1.3.17 are met by either of these two elements even when it is empty. When neither holds a `udt:DateTimeString` but one of them is there, the code therefore gives BR-CO-19, and for category `K` with no delivery date also BR-IC-11, and the rule file gives neither.
- E-invoice checks: white space before and after an amount is removed before the amount is read, for the rules and for the draft, and this includes Unicode characters such as U+00A0, U+3000 and U+FEFF. In the rule file of release 1.3.17, an amount read as `xs:decimal` may have only space, tab, line feed and carriage return around it, and a BR-DEC test that counts the characters after the decimal point, such as BR-DEC-18, counts white space after the digits too.
- E-invoice checks: the category sums of BR-S-08, BR-Z-08, BR-E-08, BR-AE-08, BR-IC-08, BR-G-08, BR-O-08, BR-IG-08 and BR-IP-08 add the lines, document level allowances and document level charges by category code (for S, IG and IP by code and rate). They do not look at the tax scheme (UBL) or the tax type code (CII) of the category, so an amount under another tax than VAT with the code `S` and the same rate counts in the sum of BR-S-08. The tests of these rules in the rule file of release 1.3.17 do not look at them either.
- E-invoice checks: BR-CO-05 to BR-CO-08 never fire. BR-12 to BR-15 and BR-53 fire also when the whole totals element is missing. The checks of BR-xx-10 for AE, E, G, IC and O look only for a reason text or code, not for what it says. BR-xx-01 for S, IG and IP fires only when no breakdown of the category exists; the other six want exactly one.
- E-invoice checks: a finding keeps at most 20 line numbers per rule. The count is the full count.
- E-invoice checks: the stored result keeps the two structure counts (elements in another namespace, elements that no binding reads) and no names of elements. It carries no text of the file.
- E-invoice checks: the stored result is one snapshot of the newest XML or PDF attachment that has one. The card names that file, its uploader and the time. Any signed-in role that can attach a file to an invoice can change which result is shown. This is display only and never approval.
- E-invoice checks: an attachment that is no readable e-invoice (not XML or PDF by its bytes, over its cap, refused by the reader, or any other error) stores no result. The attachment list, upload and download answers are unchanged.
- E-invoice checks: the limits are 5 MiB for XML, 10 MiB for a PDF, 10 MiB plus 64 KiB for the import body, and a proxy body buffer of 10 MiB plus 64 KiB for every route (`next.config.ts`). Every POST route reads the whole declared body before it answers, also for a 403 or a missing session; a limit in a reverse proxy is the place to refuse a large body earlier.
- E-invoice checks: the PDF and XML reads are synchronous, both in the e-invoice import and in the check of a file attached to an invoice. In a test with five uploads of a slow PDF at once, a health request to the same server waited 1.79 seconds, against 0.004 seconds on an idle server. The slowest file found while the PDF reader was tested took about 2 seconds of processor time on one machine; that is a measurement, not a limit.
- E-invoice checks: `POST /invoices` and `POST /invoices/:id/resubmit` take the invoice `number` only as a JSON string. A JSON number, such as `123`, answers 400 with `number must be a string`.
- E-invoice checks: a resubmit by the page keeps the stored tax category. A resubmit by API without `taxCategory` on a line sets it to null, because a resubmit replaces the lines. `POST /invoices` and `POST /invoices/:id/resubmit` take at most 500 lines; a longer list answers 400 with `an invoice takes at most 500 lines`.
- E-invoice checks: the rule check of the file and the active invoice rule set are separate: a failed file rule never blocks approval. A row of the invoice rule set that reads a field the file check also reads shows both tags on one row.

## Languages

- The language switch is per browser, not per account. PDFs, API messages and other route output use the instance default (`HEXPROCURE_LOCALE`), not the cookie.
- Another open tab keeps its language and typed text until its next navigation to another address. A click on the menu entry of the page that is already open does not reload it, and that page can then show both languages.
- Invoice rule texts are shown in English in every language, and so is the message for a stored rule set that cannot be read.
- On an invoice without an order, on a credit note, in the stated tax and tax rate fields of every invoice form and in the agent token limits, amounts and rates are typed with a decimal point in every language; `12,50` is refused with a message. Number fields (for example the requisition price, or the invoice price with an order) follow the browser.
- The purchase order PDF uses the embedded font Geist Regular in every language of the app. It has the Latin letters of Czech, Polish and German and the Cyrillic letters `А` to `я`, `Ё` and `ё`. It does not have most Greek letters (of `Α` to `ω` only `Λ Ω λ μ π ω`). Samples of Hebrew, Arabic, Thai, Chinese, Japanese and Korean had no glyph either. A letter the font does not have prints as other, wrong characters or as nothing in a supplier name or an item text (in a test, `α` printed as `±`); the narrow no-break space (U+202F) prints as `/`. The PDF has no bold face.
- The email that asks suppliers for a quotation is in English in every language. When an agent prepared the request, one added line is translated (instance default).
- Some audit entries show their code name in every language (for example `PAYMENT_FILE_EXPORTED`).

## Notes for contributors

- The indexes `requisitions_auto_approved_idx`, `idempotency_keys_created_at_idx` and `requisition_client_reference_idx` are declared in `src/lib/db/schema.ts` now, but `drizzle-kit push` is still not supported on this database. A dry run still lists statements that drop `_migrations`, the sequences `rfq_number_seq` and `contract_number_seq`, several CHECK constraints, and rename or recreate foreign keys and other indexes. Apply schema changes only with `scripts/migrate.mjs`.
- Requisition and purchase order read queries still sum line products in `int4`.
- The billing net rule (amount only on SERVICE lines) has one SQL and one TypeScript definition, but matching and the prior-invoiced sum still compute it inline. The credit note sign is also written once in SQL and once in TypeScript.
