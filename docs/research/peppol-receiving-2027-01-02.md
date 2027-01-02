# Receiving invoices over Peppol: scope, 2027-01-02

Status: complete as a scope note. Nothing here is built, and nothing is planned in `docs/roadmap.md`.

How to read the labels. "Checked" means the primary page or the code was opened directly on 2027-01-02. "Lane report" means a research agent reported it with a source on the same day and nobody re-opened the page. Sizes in section 4 are estimates from a code survey, not from a plan.

## 1. The question

HexProcure imports UBL 2.1 and CII invoices, also as XML inside a PDF, and runs 206 of the 223 EN 16931 business rules on them (`docs/einvoice.md`). It has no connection to the Peppol network. The first assumption was that the only missing piece for receiving over Peppol was an access point. This page checks that assumption and says where the law makes Peppol necessary. Sending is out of scope.

Short answer:

- That assumption was wrong. Besides an access point, the app lacks a place to hold a received invoice, an inbound receiver, supplier identifiers and the buyer's own identifiers (section 3).
- Among the countries looked at, only Belgium makes Peppol the default channel for business-to-business invoices. Germany obliges every business to be able to receive a structured invoice and says a mailbox is enough.
- Pieces 1 to 4 of the build are shared between two routes: invoices that arrive by email with an XML file, and invoices that arrive from a Peppol access point (section 4).
- For the Peppol route, use a hosted access point where the customer brings its own account and key. Do not become a certified access point (sections 5 and 6).

## 2. What the law requires of a buyer

| Country | Must a business be able to receive structured invoices from other businesses | Is Peppol the required channel | Label |
|---|---|---|---|
| Germany | Yes, since 1 January 2025, no exceptions, small businesses included | No. The law names no channel. Email, an interface, a portal download and a USB stick are given as examples, and "Dazu reicht bereits ein E-Mail-Postfach aus" | Checked: BMF questions and answers, page dated 30.11.2026, questions 8 and 12 |
| Belgium | Yes, since 1 January 2026 | Yes, by default. "Peppol is the primary format and transmission method", another channel needs agreement of both parties, and "the default track via Peppol must always be possible". Format: Peppol BIS Billing 3.0 | Checked: European Commission country page, dated 19.10.2026 |
| United Kingdom | Not today. From 1 April 2029 VAT-registered persons must be able to issue and receive VAT invoices as e-invoices | Not settled. Full scope and standards are promised 12 to 18 months before the date. According to the lane report, the roadmap names Peppol as the core framework | Date checked: GOV.UK roadmap published 28.10.2026. Peppol role: lane report |
| Netherlands | No. A cabinet plan of 11.9.2026 sets 1 July 2030 for domestic and intra-EU invoices | No. The draft bill prescribes no network | Lane report |
| Czech Republic | No, and no date | Not relevant | Lane report |
| Austria | No. Only invoices to the federal government | Optional | Lane report |
| United States | No | Not relevant. A voluntary exchange network exists that is not Peppol | Lane report; the no-mandate statement rests on a vendor page |
| France | Yes, since 1 September 2026 | No, but a state-registered platform is required. Peppol access alone does not satisfy it | Lane report |
| Poland | Yes, since 1 February 2026, through the national KSeF system in its own XML structure | Not relevant. KSeF is the channel | Lane report |
| EU (Directive 2025/516, "VAT in the Digital Age") | Duty to accept EN 16931 invoices from 1 July 2030 | No network prescribed (a reading of the text in the lane report) | Lane report |

What follows from the table:

1. A German customer needs structured invoices to reach the app. German suppliers over 800,000 EUR turnover must issue them from 1 January 2027 and all suppliers from 1 January 2028 (lane report, BMF page; a European Commission page gives a later end of the transition, and the BMF dates were used). Inferred, not sourced: the number of structured invoices a German buyer receives grows from 2027, and since the law names no channel, many will come by email. The app has no email intake (`docs/ai-roadmap.md`, item 8 and deferred row 7).
2. A Belgian customer needs Peppol. Nothing else is a full answer there.
3. The United Kingdom is the next country where Peppol may become necessary, in 2029.
4. France and Poland need their own connections, which are separate work and not part of this page.

## 3. What the app has and what it lacks

From a read-only code survey on `main` at `d4eb12ef`. Nothing was run.

| Need | State | Evidence |
|---|---|---|
| Parse UBL Invoice and CreditNote, CII, XML inside a PDF | Exists | Lane report: `src/lib/einvoice/xml-tree.ts`, `src/lib/einvoice/pdf-embedded.ts`, `src/domain/einvoice.ts` |
| Unwrap the Peppol envelope (Standard Business Document) | Missing. A root element outside the known list is refused with `UNSUPPORTED_ROOT` | Checked: `src/lib/einvoice/xml-tree.ts:145` |
| EN 16931 rules | 206 of 223 run. The 17 code list rules, the syntax binding rules and a schema check do not | Lane report: `docs/einvoice.md` |
| Peppol BIS Billing 3.0 rules, national rules such as XRechnung | Missing | Lane report: no such rules in the source. `xrechnung.xml` is only a known attachment name, and Peppol files appear only as test fixtures |
| A way in for an outside system | Missing. Import is an upload by a signed-in FINANCE or ADMIN user, or a token with `invoices:write` whose owner has one of those roles. The only webhook code signs outgoing calls | Lane report: `src/app/api/v1/invoices/import/route.ts`, `src/lib/integrations/webhook.ts` |
| A place to hold a received invoice before a person reviews it | Missing. Import returns a draft to the screen and saves nothing. The invoice status list has no state for "received, not reviewed", and an invoice row needs a supplier | Lane report: `src/lib/db/schema.ts` |
| Match the seller in the file to a supplier | Only by exact name, ignoring case. When the order reference is a valid order UUID, the supplier comes from that order and a differing name gives a warning. The seller's tax id is parsed and shown but not matched | Lane report: `src/lib/services/einvoice-import.ts` |
| Supplier identifiers | Missing. A supplier has an id, a name, an email and an archive date | Checked: `src/lib/db/schema.ts:48` |
| The buyer's own identity (legal name, VAT id, Peppol participant id) | Missing. Only a payment debtor name and IBAN, and a licensee name | Lane report: `src/lib/payments/debtor-config.ts` |
| Match to a purchase order | Only when the order reference in the file is the order's UUID. Orders have no short number a supplier could quote | Lane report: `src/lib/services/einvoice-import.ts` |
| Duplicate protection | Partly. Unique supplier and number on open invoices. No document id or content hash | Lane report: `src/lib/db/schema.ts:258` |
| Background jobs a poller could reuse | Exists. An in-process scheduler, off unless `INTEGRATION_DISPATCH_INTERVAL_MS` is set (`compose.yaml` sets it). The Postgres advisory lock is taken in the dispatch run, not in the scheduler | Checked: `src/lib/integrations/dispatch.ts:67`, `compose.yaml`. Lane report: `src/lib/integrations/scheduler.ts` |
| Secrets for an integration | Exists for outgoing connections. Encrypted OAuth tokens, environment switches | Lane report: `src/lib/security/token-crypto.ts`, `src/lib/integrations/registry.ts` |

## 4. Pieces to build

Sizes: small is under a day, medium is a few days, large is a week or more. "Email" and "Peppol" say which route needs the piece.

| # | Piece | Size | Email | Peppol |
|---|---|---|---|---|
| 1 | Inbox table for received documents: the raw file, a content hash, the sender's message id, a status, the refusal or the failed rules, and an audit event. `docs/ai-roadmap.md` item 8 already names an inbox state table | Medium | Yes | Yes |
| 2 | Supplier identifiers (VAT id, country, endpoint scheme and id), in forms and the CSV import, and matching on them in the importer. Overlaps deferred rows 15 and 40 | Medium | Yes | Yes |
| 3 | Review queue: a person turns an inbox item into an invoice, reusing the existing new-invoice form. Full automatic saving is not possible today, because an invoice without an order needs an issue date and a cost center per line. `docs/ai-roadmap.md` item 8 already names a review queue | Medium | Yes | Yes |
| 4 | The buyer's own identity, and a check that the buyer in the file is this organisation | Small to medium | Yes | Yes |
| 5 | Mail receiver: read a mailbox, take the XML or PDF attachments, put them in the inbox. `docs/ai-roadmap.md` item 8 describes it as an IMAP poll | Not sized separately; item 8 rates the whole item medium friction | Yes | No |
| 6 | Access point receiver: a poller, or a webhook with a signature check. A webhook needs a public path and a poller does not. Both need an actor that is not a user | Small to medium | No | Yes |
| 7 | Envelope unwrap, if the provider delivers the envelope | Small | No | Yes |
| 8 | Peppol BIS rules and any national rules | Large. Needed only if the access point does not validate | No | Maybe |
| 9 | The 17 code list rules | Medium | Helps | Helps |
| 10 | A short purchase order number that a supplier can quote | Small to medium | Helps | Helps |

Pieces 1 to 4 serve both routes. After them, the mail route needs piece 5 and the Peppol route needs piece 6, piece 7 if the provider delivers the envelope, and an access point.

## 5. Access point routes

Vendor pages are vendor marketing. Prices exclude VAT.

### Route A: a hosted access point with an API

| Provider | Published price | How an invoice reaches the app | Sign-up | Label |
|---|---|---|---|---|
| Recommand | 25 documents a month free, then 0.30 EUR each; 200 for 29 EUR; 1,000 for 99 EUR; 2,500 for 199 EUR; 5,000 for 349 EUR. Sent and received documents both count. One pooled volume over any number of companies, no fee per company, no setup fee | A webhook, or polling an inbox of unread documents that the app marks as read | Self-service. A representative of each company passes an identity check (lane report) | Prices and polling checked on the vendor's pricing and documentation pages |
| e-invoice.be | From 0.25 EUR a document; a start pack of 350 EUR plus 200 EUR support in the first year | Webhook or polling; original UBL, JSON and PDF | Self-service; a reseller route exists with unpublished prices | Lane report |
| Peppyrus | A free plan with up to 100 outgoing documents a month; paid plans of 15, 49 and 149 EUR. According to the lane report, receiving is not limited | Polled list with a confirm call | Self-service, API key | Free plan checked on the vendor page; the rest is lane report |
| Storecove | Per legal entity, amount not found | Webhook or pull queue | Production only after a signed contract | Lane report |
| Billit, B2Brouter, Qvalia, ePošťák | Mixed; B2Brouter is quote only | Mostly webhooks | Mixed | Lane report |

What this means for a self-hosted install: the customer opens its own account with a provider and pastes the key into HexProcure. With polling, no server of ours is in the path and the install needs no open inbound port. According to the lane report, the providers whose pages were read register the customer's participant id and carry the identity check; whether a given provider does so for a given country is a question to put to that provider (section 6, point 4). The provider APIs differ, so the app needs one inbound adapter interface and a small driver per provider, the same shape as the outgoing `Connector` interface.

What this means for a hosted HexProcure: one partner account with pooled volume. The cost per document then comes out of the flat tier price. At Recommand's published rates, 1,000 documents a month across all customers cost 99 EUR. HexProcure would be a recorded intermediary and may have to carry the identity checks of its customers (lane report).

### Route B: become a certified access point

| Item | What the pages say | Label |
|---|---|---|
| Fees for an organisation of 1 to 50 staff, access point only | 1,050 EUR sign-up, 1,850 EUR a year, 1,500 EUR certification fee that is then added to each year | Checked: OpenPeppol fees page |
| Fees with an own SMP (service metadata publisher, the service that publishes where a receiver is reached), 1 to 10 staff | 1,800 EUR sign-up, 2,750 EUR a year, 2,500 EUR certification fee each year | Checked: same page |
| Security | Every service provider must hold an ISO/IEC 27001 certificate or an equivalent from 1 October 2027 | Checked: OpenPeppol implementation plan, updated 25.6.2026 |
| Security for a new provider | No first production certificate without that certificate from 1 January 2027 | Lane report: a search excerpt of an Australian authority page, not seen on an OpenPeppol page |
| Agreement | The Czech Republic has no national Peppol authority, so the agreement is with OpenPeppol | Lane report |
| Duties | Monthly statistics, identity checks of end users with a yearly recheck, a contract with each end user, logs, breach reports | Lane report |
| Software | phase4 and phoss-ap are Apache-2.0; the licences of phoss-smp and Oxalis-NG were not read | Lane report |

Route B does nothing for a self-hosted install: the certificate belongs to the service provider, so each customer would have to become one (inferred from the certificate rules, not stated on a page read).

## 6. Recommendation

1. Do not become an access point. The yearly fees, the ISO/IEC 27001 certificate and the duties towards end users are out of proportion for a product without a production user, and the route does not serve self-hosted installs.
2. When receiving is built, build pieces 1 to 4 of section 4 first. They serve email and Peppol alike, and pieces 2 and 4 are already wanted by the invoice rules (deferred rows 15 and 40).
3. Then the mail receiver (piece 5), because larger German suppliers must issue them from 2027 and all from 2028, and the mail route needs no third party.
4. Then the Peppol receiver (piece 6, and piece 7 if needed) as a polling driver for one hosted provider, chosen with the first customer that needs it. Ask that provider in writing two things before building: whether it validates Peppol rules before delivery, which decides piece 8, and whether it registers a company from the customer's country, including one without a VAT number.
5. The triggers: a German user needs the mail route. The Peppol driver waits for a Belgian user, or for the United Kingdom rules due 12 to 18 months before April 2029.

None of this changes `docs/roadmap.md`: the work stays unplanned until a user asks.

## 7. Open points

- Which envelope and delivery mode an access point provider uses, and whether it validates Peppol rules before delivery. This decides pieces 7 and 8. One vendor claim was read: Recommand says it "automatically receives, validates, and stores" each document and hands it over through a fetch call, so for that provider pieces 7 and 8 are probably not needed. What its validation covers was not read.
- Which document types beyond 380 and 381 a Peppol receiver must accept.
- Whether a receiver is expected to send responses back over Peppol. The app sends none.
- Whether an XML file by email will satisfy the United Kingdom rules from April 2029. No statement found.
- Whether a member that runs only an access point may publish its receivers in another party's SMP. Not checked.

## 8. Sources

Opened directly on 2027-01-02:

- Bundesministerium der Finanzen, questions and answers on the mandatory e-invoice, dated 30.11.2026: https://www.bundesfinanzministerium.de/Content/DE/FAQ/e-rechnung.html
- European Commission, eInvoicing in Belgium, dated 19.10.2026: https://ec.europa.eu/digital-building-blocks/sites/spaces/DIGITAL/pages/467108877/eInvoicing+in+Belgium
- GOV.UK, Roadmap for e-invoicing implementation, published 28.10.2026: https://www.gov.uk/government/publications/e-invoicing-implementation-roadmap/roadmap-for-e-invoicing-implementation
- Recommand, pricing and receiving documents (vendor pages): https://www.recommand.eu/en/pricing and https://www.recommand.eu/en/docs/receiving-documents
- Peppyrus, home page (vendor page): https://peppyrus.be
- OpenPeppol, fees: https://peppol.org/join/fees/
- OpenPeppol, ISO/IEC 27001 implementation plan, updated 25.6.2026: https://openpeppol.atlassian.net/wiki/spaces/Security/pages/5232230408/ISO+IEC+27001+Implementation+plan

Lane report, not re-opened:

- Netherlands: https://ec.europa.eu/digital-building-blocks/sites/spaces/DIGITAL/pages/467108895/eInvoicing+in+The+Netherlands and https://www.rijksoverheid.nl/actueel/nieuws/2026/09/11/kabinet-kiest-voor-invoering-e-facturatie-en-rapportage-voor-bedrijven and the draft bill at https://www.internetconsultatie.nl/efactuur/document/16433
- Czech Republic: https://ec.europa.eu/digital-building-blocks/sites/spaces/DIGITAL/pages/467108881/eInvoicing+in+Czech+Republic
- Austria: https://ec.europa.eu/digital-building-blocks/sites/spaces/DIGITAL/pages/467108876/eInvoicing+in+Austria and https://www.usp.gv.at/themen/steuern-finanzen/umsatzsteuer-ueberblick/weitere-informationen-zur-umsatzsteuer/vorsteuerabzug-und-rechnung/e-rechnung.html
- United States: https://fedpaymentsimprovement.org/strategic-initiatives/payments-efficiency/electronic-invoices/ and, for the absence of a mandate, a vendor page: https://www.avalara.com/us/en/learn/guides/dbna-guide.html
- France: https://www.impots.gouv.fr/sites/default/files/media/1_metier/2_professionnel/EV/2_gestion/290_facturation_electronique/faq---fe_je-decouvre-la-facturation-electronique.pdf and https://www.legifrance.gouv.fr/codes/section_lc/LEGITEXT000006069576/LEGISCTA000046386164/
- Poland: https://ksef.podatki.gov.pl/pytania-i-odpowiedzi-ksef-20/ and https://www.gov.pl/web/finanse/ostatni-etap-wdrozenia-ksef-zmiany-od-1-stycznia-2027-r.
- EU: https://eur-lex.europa.eu/eli/dir/2025/516/oj/eng
- Access point providers (vendor pages): https://e-invoice.be/pricing , https://docs.e-invoice.be/guides/receiving-documents.md , https://www.storecove.com/us/en/mystorecove/faq , https://www.billit.eu/en-int/pricing/ , https://qvalia.com/pricing/ , https://epostak.sk/en/cennik , https://www.b2brouter.net/global/b2bsync/
- Recommand identity check and company handling (vendor pages): https://www.recommand.eu/en/docs/company-verification and https://www.recommand.eu/en/docs/managing-companies
- OpenPeppol authorities and onboarding: https://peppol.org/members/peppol-authorities/ and https://peppol.org/wp-content/uploads/2024/04/how_to_set-up_a__post-award__peppol_access_point_v2.1.pdf
- Service provider agreement, copy of the Italian authority: https://peppol.agid.gov.it/attachments/PeppolServiceProviderAgreement_v4.0.2_AGID_update_final.pdf
- Open-source access point software: https://github.com/phax/phase4 and https://github.com/phax/phoss-ap

Known weak points in the lane report: the European Commission page and the BMF page disagree on when the German transition ends (the BMF date was used); the United States statement rests on a vendor page; several pages were read as excerpts through a fetch tool; the pricing page of Storecove did not open. Other providers that were looked at and gave no usable page (ecosio, Tickstar, Banqup) are left out of section 5.
