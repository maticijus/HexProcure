# Invoice rules

Invoice rules are a list of checks that your install owns. Each rule looks at fields of an invoice that the app holds, says in plain words what it checked, and has a level: off, a warning, or a block on approval. You apply one of three starting lists (EU, UK, US), then change the levels, parameters and labels to fit your business. The app checks fields against a list the user owns.

> These templates are a starting point, not tax or legal advice. The EU template takes its legal rules from the VAT Directive only and leaves out the national rules of the member states. Check every rule with your tax advisor before you rely on it.

## The model

A **rule** has a key (for example `uk.due_date`), a check, a level, parameters, a label and a source. The source has a kind, a cite and a quote. A source of kind `LAW` or `GUIDANCE` carries the words of the text it cites; a source of kind `PRACTICE` is a business habit and its label starts with "Practice:".

**Check kinds** (the code is in `src/domain/invoice-rules/checks.ts`):

| Kind | What it checks |
|---|---|
| `present` | every named invoice field is set (text that is empty after trimming counts as not set) |
| `each_line_present` | every line has every named line field; the failing line numbers (from 1) are listed; an invoice without lines fails |
| `tax_rate_allowed` | every line that has a rate has a rate from `allowedRatesBps`; an empty list means the rule is not configured |
| `format` | a field fits `idFormat` (prefixes, prefix letters, digits); the parameter is never turned into a regular expression |
| `currency_is` | the invoice currency equals `params.currency` |
| `tax_matches_lines` | the stated tax and the tax computed from the lines differ by `toleranceMinor` or less |
| `issue_date_window` | the issue date is not more than `maxAgeDays` before today and not more than `maxFutureDays` after it |

**Outcomes**: `PASS`, `FAIL`, `NOT_CONFIGURED`, `NOT_APPLICABLE` and `NOT_CHECKED`. A rule whose level is `OFF` gives no result.

**Levels**: `OFF` (not run), `WARN` (the failure shows on the invoice), `BLOCK` (the failure also stops approval).

**Parameters** (all optional, validated on every edit): `thresholdMinor` with `thresholdCurrency` (an invoice in that currency below the threshold gives `NOT_APPLICABLE`; an invoice in another currency is not converted and the rule runs), `allowedRatesBps` (at most 20 unique integers from 0 to 10000), `idFormat`, `currency`, `toleranceMinor` (0 to 1,000,000), `maxAgeDays` and `maxFutureDays` (0 to 3650). Money is in integer minor units. A parameter that the check kind does not read is refused.

**A rule that needs a field.** A rule names the fields it reads. Some fields are not held by the app today: the supply date and the supplier tax id, legal name, address and country. A rule that needs one of them is shipped at level `OFF`, cannot be raised above `OFF`, and so gives no result. It starts to work only after a later version of the app holds the field.

**Why BLOCK is limited to fields that can be corrected.** A block on approval only helps if the person can clear it. Today a saved invoice can change its issue date, due date and payment terms and nothing else (`PATCH /invoices/:id`); its number, currency, stated tax and lines cannot be changed. A rule that reads a field that cannot be corrected after saving has a highest level of `WARN`, and the server refuses `BLOCK` for it. A rule on the issue date or the due date can go up to `BLOCK`. The tax comparison cannot be raised to `BLOCK` for this reason. The column "Highest level" in the tables below shows the limit of each rule.

An edit changes only the level, the parameters and the label. The key, the check and the source never change.

## Applying, changing, resetting, turning off

All of this is done by an ADMIN on the page `/admin/invoice-rules` (FINANCE can read the page and sees no control; other roles get no access), or with the routes in [api-contract.md](api-contract.md#invoice-rules). No API token can use these routes.

- **Apply**: pick a template. The app stores a copy of the template as your rule set, with each level lowered to the highest level its fields allow. Only one rule set is active at a time. Applying while a set is active needs "apply another template" (`replace`); the old set is switched off and its row is kept.
- **Change**: edit the level, the parameters or the label of one rule. The label is shown to every role that can read an invoice, so write nothing into a label that those roles must not read.
- **Compare**: the page and `GET /invoice-rules/active` show, per rule, what differs from the shipped template.
- **Reset**: reset one rule, or the whole set, to the shipped template. Reset all also takes the version and as-of date of the shipped template and adds or removes rules so that the set matches it.
- **Turn off**: no set is active afterwards and no check runs; the row is kept.
- Every change is audited as `invoice_rule_set`: `APPLIED` (with `templateKey`, `templateVersion` and `replacedSetId`), `RULE_CHANGED` and `RULE_RESET` (with the old and the new value), `SET_RESET` (with `changed`, `added` and `removed`) and `TURNED_OFF` (with `templateKey`).
- Every change to the active set (edit, reset one, reset all) takes the `version` of the set. Take it from the apply answer or from a read; a stale one is refused with 409. Set versions never repeat across sets, so a version from a replaced set is stale.

## What the check does in the invoice flow

- The result is computed from the active set and the invoice at the moment of the request. Nothing is stored.
- `GET /invoices/:id` has a `ruleCheck` member: `null` when no set is active or the active set cannot be read, for a credit note, and for an invoice that is `APPROVED`, `REJECTED` or `VOIDED`; otherwise `{ ruleSet, blocked, results }`, with one result per failed rule of level `WARN` or `BLOCK` (key, level, label, failing line numbers). The invoice page shows the results in a card, with the sentence above.
- The check shows failed rule keys, levels and labels to every role that can read the invoice. An ADMIN should write nothing into a label that other roles must not read.
- `POST /invoices` and `POST /invoices/:id/match` return the same `ruleCheck`, but only to a session or to a token that is allowed to read the invoice (a token with `invoices:write` only gets `null`).
- A stored rule set that cannot be read makes approve, `GET /invoice-rules/active` and the rule edits answer 409 with `details.rule` `INVOICE_RULES_MALFORMED`. An ADMIN turns the set off or applies a template again.
- `POST /invoices/:id/approve` on an invoice with a failing `BLOCK` rule answers 409 `INVALID_STATE` with `error.details` `{ rule: "INVOICE_RULE_BLOCK", ruleKeys }`, and the invoice stays as it was. This holds for an invoice with an order and for every step of an invoice without one. Fill the due date or lower the rule, and approve again.
- Credit notes are not checked.
- The active rule set is read without a lock during approval. A rule that an ADMIN raises at the same moment may not apply to that approval.

## A new app version and an active set

An active set is your copy. A new app version does not change it. If the shipped template has a higher version than your set, the page shows a notice that names the rules the newer template adds or changes; nothing changes until an ADMIN resets a rule or the whole set, or applies the template again.

## What is not covered

- The national rules of the member states, and the rules of any country that has no template.
- E-invoicing mandates and the formats they use. The XML import reads fields and checks the shape of a file; it validates no schema.
- Which tax applies to a supply, and at what rate. The rate list only says which rates may appear.
- Credit notes.
- The fields that the app does not hold yet: supply date, supplier tax id, legal name, address and country. Rules that need them are shipped `OFF`.

## Templates

The tables are the data of `src/domain/invoice-rules/templates/`. "Level" is the level a template ships with and "Highest level" is the limit explained above. A rule at `OFF` that needs a field is not checked. The sentences in the labels and in the left-to-user lists are the ones in the template data. A quote of a source in the template data writes a long dash as [long dash].

### EU invoice details (VAT Directive) (`eu`)

Template version 1, as of 2026-12-19.

Sources:

- Council Directive 2006/112/EC of 28 November 2006 on the common system of value added tax, consolidated text, https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:02006L0112-20250414, version 02006L0112 [long dash] EN [long dash] 14.04.2025 [long dash] 031.001, read on 2026-12-19

| Rule key | Label | Level | Highest level | Source kind | Cite |
|---|---|---|---|---|---|
| `eu.issue_date` | An issue date is entered for the invoice | WARN | BLOCK | LAW | Directive 2006/112/EC, Article 226(1) |
| `eu.invoice_number` | An invoice number is entered | WARN | WARN | LAW | Directive 2006/112/EC, Article 226(2) |
| `eu.supplier_vat_id` | A VAT identification number is recorded for the supplier | OFF | OFF | LAW | Directive 2006/112/EC, Article 226(3) |
| `eu.supplier_vat_id_prefix` | The VAT identification number recorded for the supplier starts with two letters | OFF | OFF | LAW | Directive 2006/112/EC, Article 215 |
| `eu.supplier_name_address` | A full name and an address are recorded for the supplier | OFF | OFF | LAW | Directive 2006/112/EC, Article 226(5) |
| `eu.line_description` | Every line has a description and a quantity | WARN | WARN | LAW | Directive 2006/112/EC, Article 226(6) |
| `eu.supply_date` | A supply date is entered for the invoice. The app asks for it on every invoice; the Directive asks for it only in so far as that date can be determined and differs from the date of issue. | OFF | OFF | LAW | Directive 2006/112/EC, Article 226(7) |
| `eu.unit_price` | Every line has a unit price, which the app treats as the price without VAT | WARN | WARN | LAW | Directive 2006/112/EC, Article 226(8) |
| `eu.vat_rate` | Every line has a VAT rate entered | WARN | WARN | LAW | Directive 2006/112/EC, Article 226(9) |
| `eu.vat_amount` | The VAT amount of the invoice is entered. The app asks for it on every invoice; the Directive does not ask for it where a special arrangement is applied under which the Directive excludes that detail. | WARN | WARN | LAW | Directive 2006/112/EC, Article 226(10) |
| `eu.vat_currency` | The invoice is in the currency set in this rule. An invoice in another currency is flagged so that a person checks on the document that the VAT amount is shown in the national currency of the member state. | WARN | WARN | LAW | Directive 2006/112/EC, Article 230 |
| `eu.allowed_rates` | Practice: every VAT rate on the invoice is on your list of rates | WARN | WARN | PRACTICE | none |
| `eu.due_date` | Practice: a due date is entered for the invoice | WARN | BLOCK | PRACTICE | none |
| `eu.tax_matches_lines` | Practice: the VAT amount entered matches the amount computed from the lines, within the tolerance set in this rule | WARN | WARN | PRACTICE | none |
| `eu.issue_date_window` | Practice: the issue date lies inside the window set in this rule, which starts as not in the future and not older than 365 days | WARN | BLOCK | PRACTICE | none |

Left to the user:

- `eu.left.who_issues`: Whether the document is an invoice that a taxable person issues under Article 220 or 221, for example for a supply to another taxable person or to a non-taxable legal person. Article 226 lists the details required for VAT purposes on such invoices. Under Article 220(2), and without prejudice to Article 221(2), no invoice is required for the exempt services of Article 135(1)(a) to (g); Article 221(2) lets a member state require one from a taxable person established in its territory, or with a fixed establishment there from which the supply is made, for such services made in that territory or outside the Community. (Directive 2006/112/EC, Articles 226 (opening words), 220(1), 220(2) and 221(2))
- `eu.left.member_state`: Which member state sets the invoicing rules for the supply, and the national rules of that state. As a rule it is the member state where the supply is deemed to be made; Article 219a(2) sets exceptions. This template covers the Directive only. (Directive 2006/112/EC, Article 219a(1) and (2))
- `eu.left.customer_vat_id`: The VAT identification number of your business on the document, where your business is liable for payment of the VAT on the supply or receives a supply of goods under Article 138, and where a member state requires it in other cases. (Directive 2006/112/EC, Articles 226(4) and 227)
- `eu.left.customer_name_address`: The full name and address of your business on the document. (Directive 2006/112/EC, Article 226(5))
- `eu.left.sequential_number`: That the invoice number is a sequential number, based on one or more series, which uniquely identifies the invoice. The app checks only that a number is entered. (Directive 2006/112/EC, Article 226(2))
- `eu.left.amounts_per_rate`: The taxable amount per rate or exemption as the document states it, that the unit price on the document is exclusive of VAT, and any discounts or rebates not included in the unit price. (Directive 2006/112/EC, Article 226(8))
- `eu.left.mentions`: The mentions "Cash accounting", "Self-billing" and "Reverse charge" on the document, in the cases where Article 226 calls for them. (Directive 2006/112/EC, Article 226, points (7a), (10a) and (11a))
- `eu.left.exemption_reference`: Where the supply is exempt, a reference on the document to the provision that exempts it, or another reference that shows that the supply is exempt. (Directive 2006/112/EC, Article 226(11))
- `eu.left.special_cases`: The details for the supply of a new means of transport, for the margin schemes of Article 226 points (13) and (14), and for a tax representative who is liable for payment of VAT. (Directive 2006/112/EC, Article 226(12) to (15))
- `eu.left.reverse_charge_omission`: Whether the supplier is not established in the member state where the tax is due, or its establishment there does not intervene in the supply, while your business is liable for payment of the VAT. Such a supplier may omit the details of Article 226 points (8), (9) and (10) and state the taxable amount instead. The app does not know this and still runs its unit price, VAT rate and VAT amount rules on such an invoice. (Directive 2006/112/EC, Article 226a)
- `eu.left.simplified_invoice`: Whether a simplified invoice is allowed, with the shorter list of details of Article 226b. Member states allow one where the amount is not higher than EUR 100 or the equivalent in national currency, for a document treated as an invoice under Article 219, or where the supplier benefits from the exemption for small enterprises of Article 284, except in the cases of Article 220a(2). After consulting the VAT Committee, a member state may also allow the shorter list in the cases of Article 238(1), for example above EUR 100 and up to EUR 400, except in the cases of Article 238(3). The app applies its full list to every invoice. (Directive 2006/112/EC, Articles 220a, 226b and 238(1) and (3))
- `eu.left.vat_national_currency`: Where the amounts are in another currency, that the VAT amount on the document is expressed in the national currency of the member state, converted as Article 91 provides. The app does not convert currencies. (Directive 2006/112/EC, Article 230)

### UK VAT invoice details (`uk`)

Template version 1, as of 2026-12-19.

Sources:

- The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 14, https://www.legislation.gov.uk/uksi/1995/2518/regulation/14, version Latest available (Revised). Page note: "There are currently no known outstanding effects for The Value Added Tax Regulations 1995, Section 14." Last change in the page timeline: 08/11/2021, read on 2026-12-19
- The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 13, https://www.legislation.gov.uk/uksi/1995/2518/regulation/13, version Latest available (Revised). Page note: "There are currently no known outstanding effects for The Value Added Tax Regulations 1995, Section 13.", read on 2026-12-19
- The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 16, https://www.legislation.gov.uk/uksi/1995/2518/regulation/16, version Latest available (Revised). Page note: "There are currently no known outstanding effects for The Value Added Tax Regulations 1995, Section 16.", read on 2026-12-19
- The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 16A, https://www.legislation.gov.uk/uksi/1995/2518/regulation/16A, version Latest available (Revised). Page note: "There are currently no known outstanding effects for The Value Added Tax Regulations 1995, Section 16A.", read on 2026-12-19
- The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 20, https://www.legislation.gov.uk/uksi/1995/2518/regulation/20, version Latest available (Revised). Page note: "There are currently no known outstanding effects for The Value Added Tax Regulations 1995, Section 20.", read on 2026-12-19
- Value Added Tax Act 1994, section 2, https://www.legislation.gov.uk/ukpga/1994/23/section/2, version Page note: "up to date with all changes known to be in force on or before 17 December 2026"; one effect not yet applied: Sch. 9ZD Pt. 5A inserted by S.I. 2026/1204 reg. 3(3), read on 2026-12-19
- Value Added Tax Act 1994, section 29A, https://www.legislation.gov.uk/ukpga/1994/23/section/29A, version Page note: "up to date with all changes known to be in force on or before 19 December 2026"; one effect not yet applied: Sch. 9ZD Pt. 5A inserted by S.I. 2026/1204 reg. 3(3), read on 2026-12-19
- Value Added Tax Act 1994, section 30, https://www.legislation.gov.uk/ukpga/1994/23/section/30, version Page note: "up to date with all changes known to be in force on or before 19 December 2026"; one effect not yet applied: Sch. 9ZD Pt. 5A inserted by S.I. 2026/1204 reg. 3(3), read on 2026-12-19
- HMRC, VAT guide (VAT Notice 700), sections 16 and 17, https://www.gov.uk/guidance/vat-guide-notice-700, version Last updated: 25 November 2026, read on 2026-12-19
- GOV.UK, Register for VAT: How to register, https://www.gov.uk/register-for-vat/how-register-for-vat, version no date shown on the page; the GOV.UK content API (same host) gives public_updated_at 2024-10-10, read on 2026-12-19

| Rule key | Label | Level | Highest level | Source kind | Cite |
|---|---|---|---|---|---|
| `uk.invoice_number` | An invoice number is entered | WARN | WARN | LAW | The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 14(1)(a) |
| `uk.time_of_supply` | A time of supply is entered for the invoice | OFF | OFF | LAW | The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 14(1)(b) |
| `uk.issue_date` | An issue date is entered for the invoice | WARN | BLOCK | LAW | The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 14(1)(c) |
| `uk.supplier_name_address` | A name and an address are recorded for the supplier | OFF | OFF | LAW | The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 14(1)(d) |
| `uk.supplier_vat_number` | A VAT registration number is recorded for the supplier | OFF | OFF | LAW | The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 14(1)(d) |
| `uk.supplier_vat_number_format` | Practice: the supplier's VAT registration number has nine digits, with or without the letters GB or XI in front | OFF | OFF | PRACTICE | Business practice; background: GOV.UK, Register for VAT: How to register, "After you register"; The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 14(2)(b) |
| `uk.line_description` | Every line has a description | WARN | WARN | LAW | The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 14(1)(g) |
| `uk.line_quantity_rate` | Every line has a VAT rate, and a quantity of the goods or an extent of the services in its quantity field | WARN | WARN | LAW | The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 14(1)(h) |
| `uk.vat_total` | The total VAT of the invoice is entered | WARN | WARN | LAW | The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 14(1)(l) |
| `uk.vat_in_sterling` | The invoice is in pounds sterling; an invoice in another currency is flagged so that a person checks the VAT total in sterling on the document | WARN | WARN | LAW | The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 14(1)(h), (i) and (l) |
| `uk.unit_price` | Every line has a unit price | WARN | WARN | LAW | The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 14(1)(m) |
| `uk.allowed_rates` | Every VAT rate on the invoice is on your list of rates; the list ships with 20%, 5% and 0% | WARN | WARN | LAW | Value Added Tax Act 1994, sections 2(1), 29A(1) and 30(1) |
| `uk.due_date` | Practice: a due date is entered for the invoice | WARN | BLOCK | PRACTICE | Business practice |
| `uk.tax_matches_lines` | Practice: the VAT total entered matches the amount computed from the lines, within the tolerance of this rule | WARN | WARN | PRACTICE | Business practice |
| `uk.issue_date_window` | Practice: the issue date is not in the future and not older than a year | WARN | BLOCK | PRACTICE | Business practice |

Left to the user:

- `uk.left.supplier_registered`: Whether the supplier is registered for VAT. Regulation 13(1) puts the duty to provide a VAT invoice on a registered person, for example one who makes a taxable supply in the United Kingdom to a taxable person. (The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 13(1))
- `uk.left.no_invoice_required`: Whether the supply needs a VAT invoice at all. Regulation 20 says that regulations 13, 14, 15, 16, 17, 18 and 19 do not apply to some supplies made in the United Kingdom, among them a zero-rated supply other than a supply for the purposes of an acquisition in another member State. (The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 20(a))
- `uk.left.sequential_number`: That the invoice numbers of the supplier are sequential and unique. The app checks only that a number is entered. Regulation 14(1)(a) names a sequential number based on one or more series which uniquely identifies the document. (The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 14(1)(a))
- `uk.left.customer_name_address`: Your own name and address on the document. Regulation 14(1)(e) names the name and address of the person to whom the goods or services are supplied. (The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 14(1)(e))
- `uk.left.amounts_excluding_vat`: The amount payable excluding VAT for each description, and the gross total amount payable excluding VAT, as the document states them. Regulation 14(1)(h) and (i) name both. (The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 14(1)(h) and (i))
- `uk.left.cash_discount`: The rate of any cash discount offered. Regulation 14(1)(j) names it. (The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 14(1)(j))
- `uk.left.references`: The references "margin scheme: works of art", "margin scheme: antiques or collectors' items", "margin scheme: second-hand goods", "margin scheme: tour operators", "reverse charge" and "free zone", where the supply falls under them. Regulation 14(1)(n), (o) and (p) name them. (The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 14(1)(n), (o) and (p))
- `uk.left.exempt_zero_rated`: Exempt and zero-rated goods or services shown apart from other supplies on the document, with a separate gross total for each supply and rate. Regulation 14(4) names this. (The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 14(4))
- `uk.left.simplified_invoice`: Whether a shorter invoice is enough. Where the consideration for a supply does not exceed £250, regulation 16A lets the VAT invoice contain fewer particulars, and regulation 16 does the same for a retailer; where the supplier is identified for VAT in Northern Ireland, only for a supply other than to a person in another member State. The app does not know the value or kind of supply and applies the same rules to every invoice. (The Value Added Tax Regulations 1995 (SI 1995/2518), regulations 16(1) and 16A)
- `uk.left.northern_ireland`: Invoices from a supplier identified for VAT in Northern Ireland to a person in another member State. Regulation 14(2) sets other particulars for them, among them the letters "XI" as a prefix to the supplier registration number. (The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 14(2))
- `uk.left.vat_total_in_sterling`: The VAT total in sterling when the invoice is in another currency. The app holds one currency per invoice. Regulation 14(1)(l) names the total amount of VAT chargeable, expressed in sterling. (The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 14(1)(l))
- `uk.left.rate_applies`: Which VAT rate applies to each supply. The app does not decide it; the rate list only says which rates may appear. The 5 per cent rate applies to supplies of a description in Schedule 7A. A supply is zero-rated, among other cases, where the goods or services or the supply are of a description in Schedule 8. (Value Added Tax Act 1994, sections 29A(1) and 30(2))

### US accounts payable practice (`us`)

Template version 1, as of 2026-12-19.

Sources:

- Instructions for the Requester of Form W-9, https://www.irs.gov/instructions/iw9, version Revised: 03/2024, read on 2026-12-19
- Instructions for Forms 1099-MISC and 1099-NEC, https://www.irs.gov/instructions/i1099mec, version Revised: 12/2026, read on 2026-12-19
- Publication 583, Starting a Business and Keeping Records, https://www.irs.gov/publications/p583, version Revised: December 2024, read on 2026-12-19

| Rule key | Label | Level | Highest level | Source kind | Cite |
|---|---|---|---|---|---|
| `us.invoice_number` | Practice: an invoice number is entered | WARN | WARN | PRACTICE | Business practice |
| `us.issue_date` | Practice: an invoice date is entered | WARN | BLOCK | PRACTICE | Business practice |
| `us.due_date` | Practice: a due date is entered for the invoice | WARN | BLOCK | PRACTICE | Business practice |
| `us.line_description` | Practice: every line has a description | WARN | WARN | PRACTICE | IRS, Publication 583 (Rev. December 2024), Supporting Documents, Expenses; IRS guidance, background only |
| `us.tax_amount_entered` | Practice: a tax amount is entered for the invoice, zero included, so that sales tax is recorded apart from the net amount | WARN | WARN | PRACTICE | Business practice |
| `us.supplier_tin_on_file` | Practice: a taxpayer identification number is recorded for the supplier | OFF | OFF | PRACTICE | IRS, Instructions for the Requester of Form W-9 (Rev. March 2024), Individual Taxpayer Identification Number (ITIN); IRS guidance, background only |
| `us.supplier_tin_format` | Practice: the supplier's taxpayer identification number has nine digits | OFF | OFF | PRACTICE | IRS, Instructions for Forms 1099-MISC and 1099-NEC (Rev. December 2026), Recipient's TIN; IRS guidance, background only |
| `us.supplier_name_address` | Practice: a legal name and an address are recorded for the supplier | OFF | OFF | PRACTICE | IRS, Instructions for the Requester of Form W-9 (Rev. March 2024), Names and TINs To Use for Information Reporting; IRS guidance, background only |
| `us.tax_matches_lines` | Practice: the tax amount entered matches the amount computed from the lines | WARN | WARN | PRACTICE | Business practice |
| `us.issue_date_window` | Practice: the invoice date is not in the future and not older than a year | WARN | BLOCK | PRACTICE | Business practice |

Left to the user:

- `us.left.sales_tax`: State and local sales tax: whether it applies to the purchase and at what rate. No state or local text was read for this template, and the app does not check it. (State and local law, not read)
- `us.left.information_returns`: Whether payments to the supplier have to be reported on an information return, such as Form 1099-NEC or Form 1099-MISC, and the threshold for the year of payment. The app does not check this. (IRS, Instructions for Forms 1099-MISC and 1099-NEC (Rev. December 2026), What's New, Increase in threshold for requiring filing of certain information returns and backup withholding)
- `us.left.backup_withholding`: Whether backup withholding applies to a payment to the supplier, for example because the supplier did not give a taxpayer identification number. The app does not check this. (IRS, Instructions for the Requester of Form W-9 (Rev. March 2024), Purpose)
- `us.left.form_w9`: Getting a Form W-9 from the supplier. The app stores no form and does not check this. (IRS, Instructions for the Requester of Form W-9 (Rev. March 2024), Individual Taxpayer Identification Number (ITIN))

