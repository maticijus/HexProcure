# E-invoice import and file checks

HexProcure reads an e-invoice file into a draft and runs a list of rules over it. The list shows which rules failed. It never blocks the save, and it never blocks approval: the active [invoice rule set](invoice-rules.md) decides what blocks approval. This page says what is read, which rules run, how they are proven, what is not checked and which limits apply. Edge cases of each part are in [limits.md](limits.md#e-invoice-checks); the routes are in [api-contract.md](api-contract.md).

## What is read

- **Two syntaxes:** UBL 2.1 (`Invoice` and `CreditNote`) and Cross Industry Invoice (`CrossIndustryInvoice`). The artefact README names them as "UBL 2.1 (ISO/IEC 19845:2015)" and "Cross Industry Invoice (D16B)".
- **XML inside a PDF:** the XML is read from a PDF attachment with one of three file names: `factur-x.xml`, `zugferd-invoice.xml` or `xrechnung.xml` (compared without case; the exact spelling `ZUGFeRD-invoice.xml` is not a known name). The PDF is read by a reader in this repository, with no new dependency. Page content, metadata, fonts, forms and scripts are not read. An encrypted PDF is refused.
- **The bytes decide the container.** A file that starts with `%PDF-` is a PDF, whatever its declared type or name.
- **Namespaces:** an element must be in a namespace of its syntax. An element in another namespace, or in none, is left out with everything below it and counted in the result. A prefix with no declaration is refused as not well formed.
- **Attributes kept:** `currencyID`, `unitCode`, `format`, `schemeID`, `listID` and `mimeCode`. `xmlns` declarations are read to check namespaces and are not kept.
- **Parser limits:** a DOCTYPE, an entity declaration and a processing instruction other than the XML declaration are refused. Text must be UTF-8.

The import route reads the file and writes nothing. A person checks the draft and saves it; the file is then attached to the invoice. When a file is attached to an invoice, the same checks run on the attached bytes and the result is stored on the attachment (see [Stored result](#stored-result)).

## Which rules run

Rule ids and levels follow the EN 16931 validation artefacts, release 1.3.17 (https://github.com/ConnectingEurope/eInvoicing-EN16931). The checks and their sentences are written in this repository.

- **206 rules run.** 205 are `fatal` and 1 is `warning`. The release holds 223 business rules (ids that start with BR); its syntax binding rules do not run here.
- **Level words:** `fatal` or `warning`, one per syntax. BR-51 is `warning` in UBL and `fatal` in CII; every other rule is `fatal` in both.
- **By batch:** core 60 rules, calculation 43, VAT 96, code lists 7.
- **A finding holds** the rule id, the level, a count and up to 20 file line numbers. It never holds a value from the file. The sentence of a rule is English data written in this repository; it is not a catalog key, so a language pack does not change it.
- **Not run (17 code list rules):** BR-CL-01, BR-CL-07, BR-CL-08, BR-CL-10, BR-CL-11, BR-CL-13, BR-CL-14, BR-CL-15, BR-CL-16, BR-CL-19, BR-CL-20, BR-CL-21, BR-CL-22, BR-CL-23, BR-CL-25, BR-CL-26 and BR-CO-09. The code list files of release 1.3.17 are not in this repository, and no list is fetched at run time.
- **Code rules that run (7):** BR-CL-03, BR-CL-04, BR-CL-05, BR-CL-06, BR-CL-17, BR-CL-18 and BR-CL-24. Their lists are written in this repository: 177 ISO 4217 currency codes (written on 2026-12-23, they do not change with the Node version), the ten tax category codes, three date codes per syntax and six media types. The date codes and media types follow release 1.2.3 of the artefacts (Apache License 2.0).

## How the rules are proven

The official test files of release 1.3.17 are in `src/lib/einvoice/__fixtures__/en16931/`, unmodified. The suite runs every expectation against the rules. Expectations passed are from the count lines of `npx vitest run src/domain/en16931 src/lib/einvoice` on this version; the rule columns are counted from the rule list and the official files:

| Batch | Expectations passed | Rules with an official case | Rules in the batch |
|---|---|---|---|
| core | 312 of 312 | 58 | 60 |
| calculation | 153 of 153 | 18 | 43 |
| VAT | 587 of 587 | 95 | 96 |
| code lists | 17 of 18 | 7 | 7 |
| all | 1,069 of 1,070 | 178 | 206 |

The rules number of a count line is the rules with an official case for core, and the batch size for the other three.

- That is 1,069 of 1,070 expectations of the rules that run. The one that is not passed is `unit-ubl-creditnote/BR-CL-18.xml`, second case (an accepted exception: the binding of a credit note reads `CreditNoteLine` only).
- The official files hold 1,142 expectations in 1,140 cases. The other 72 belong to rules not run here: 34 to the code list rules listed above, and 38 to other ids of the files (UBL-DT, UBL-SR and BR-CO-25). The engine reads all 1,140 cases.
- The 62 official whole documents copied here (18 of the 19 UBL examples, 15 CII examples, 29 UBL documents) pass with no failed rule of the four batches.
- **Rules that rest on this repository's own cases only (28),** because the official files hold no case for them: BR-B-01, BR-B-02, BR-CO-05, BR-CO-06, BR-CO-07, BR-CO-08, BR-DEC-01, BR-DEC-02, BR-DEC-05, BR-DEC-06, BR-DEC-09 to BR-DEC-20, BR-DEC-23, BR-DEC-24, BR-DEC-25, BR-DEC-27, BR-DEC-28 and BR-IC-10. The own cases are in `src/lib/einvoice/__fixtures__/own-cases/` (154 files).
- **The CII proof is thin.** The official unit files hold two CII files with 9 expectations, for BR-CO-15 and BR-CO-17. Own CII cases (a failing file and a passing file) exist for 40 rules: core 12, calculation 10, VAT 11, code lists 7. So 42 of the 206 rules have a failing CII case. For the other 164 rules, the only CII evidence is that the 15 official CII example documents pass with no failed rule.

## What is not checked

- The syntax binding rules (the rule ids that start with UBL- or CII-).
- An XML schema. A file that a schema would refuse can still be read when the elements the importer needs are there. The result counts elements that are in a foreign namespace and elements that no binding reads.
- National rule sets and extensions.
- Signatures and seals.
- The visual part of a PDF, and whether it matches the XML.
- The PDF metadata, including any profile name it holds.
- The 17 code list rules named above.
- Tax law. The rules check the shape and the sums of a file. They do not decide whether an invoice is correct under the law of any country.

## Limits

| What | Limit |
|---|---|
| XML file | 5 MiB (5,242,880 bytes), 500 lines of the invoice, 32 levels, 32 attributes on one element, 50,000 elements |
| PDF file | 10 MiB (10,485,760 bytes); the XML inside, after inflate, 5 MiB |
| Import request body | 10 MiB plus 64 KiB (10,551,296 bytes); a larger `Content-Length` answers 413 |
| Body buffer of the proxy | 10 MiB plus 64 KiB for every route, set in `next.config.ts` |
| One PDF, decoded | 16 MiB of decoded stream bytes in all streams together, 200 times the compressed size per embedded file stream, 50,000 cross-reference entries, nesting 16, 32 embedded files, 64 object streams, 32 cross-reference sections |
| One PDF, parsed | 16 MiB of bytes scanned, 100,000 parsed values, 64 KiB per token, 5,000 cross-reference subsections, a chain of 16 references, a name tree of depth 8 with 256 nodes |
| Line numbers per finding | 20 |

Compressed bytes given to the decoder and entries of a name array count against the 16 MiB scanned, and the header pairs of an object stream count against the parsed values.

A PDF over a limit of the rows "One PDF, decoded" and "One PDF, parsed", or with an XML inside over 5 MiB, answers `PDF_LIMIT`.

- **A reverse proxy is the place to refuse early.** Every POST route reads the whole declared body before it answers, also for a 403. A limit in front of the app refuses a large body before it reaches the server. Behind a proxy with the limit of the body cap, a larger body gets the 413 of the proxy, not the JSON answer of the app.
- A PDF over its cap answers 413 with the PDF sentence: "The PDF is larger than 10 MiB." An XML over its cap answers 413 "The file is larger than 5 MiB."
- A request with no `Content-Length` header, or one that is not a number, answers 411.

## Refusals

A refused file answers 400 `VALIDATION` with one of these sentences. `details.rule` holds the rule name. Two rows differ on the import route: TOO_LARGE and PDF_TOO_LARGE answer 413 with the sentence and no `details` (see [Limits](#limits)). PDF_NOT_A_PDF is not answered by the import route, because a file that does not start with `%PDF-` is read as XML.

| Rule | Sentence |
|---|---|
| EMPTY | The file is empty. |
| TOO_LARGE | The file is larger than 5 MiB. |
| NOT_UTF8 | The file is not UTF-8 text. |
| DOCTYPE | Files with a DOCTYPE or an entity declaration are not accepted. |
| TOO_DEEP | The XML is nested too deeply. |
| TOO_MANY_ATTRIBUTES | An XML element has too many attributes. |
| TOO_MANY_ELEMENTS | The XML has too many elements. |
| PROCESSING_INSTRUCTION | Processing instructions such as a stylesheet line are not accepted, only a short XML declaration at the start. |
| UNSUPPORTED_ROOT | The file is not a UBL invoice, a UBL credit note or a CII invoice. |
| NOT_WELL_FORMED | The XML is not well formed. |
| UNSUPPORTED_TYPE_CODE | The document type code is not supported. |
| MIXED_CURRENCIES | The document mixes currencies. |
| MISSING_NUMBER | The document has no number. |
| MISSING_CURRENCY | The document has no usable currency. |
| INVALID_AMOUNT | An amount in the document cannot be read. |
| NO_LINES | The document has no lines. |
| TOO_MANY_LINES | The document has more than 500 lines. |
| CURRENCY_MISMATCH_ORDER | The file is in another currency than the purchase order it names. |
| CURRENCY_MISMATCH_CREDITED_INVOICE | The file is in another currency than the invoice it credits. |
| TIME_LIMIT | Reading the file took longer than the server allows. |
| PDF_NOT_A_PDF | The file is not a PDF. |
| PDF_TOO_LARGE | The PDF is larger than 10 MiB. |
| PDF_ENCRYPTED | The PDF is encrypted. Encrypted PDFs are not read. |
| PDF_DAMAGED | The PDF is damaged or its structure cannot be read. |
| PDF_UNSUPPORTED | The PDF uses a stream encoding that is not read. |
| PDF_LIMIT | The PDF is larger or more complex than the reader accepts. |
| PDF_NO_EINVOICE | The PDF has no attached invoice file named factur-x.xml, zugferd-invoice.xml or xrechnung.xml. A PDF without one can go through the invoice file field of the same page (the OCR intake). |
| PDF_SEVERAL_EINVOICES | The PDF has more than one attached invoice file with a known name, so none is picked. |

- A refusal from UNSUPPORTED_TYPE_CODE down to CURRENCY_MISMATCH_CREDITED_INVOICE answers with the rule list too, because the file could be read: `details.validation`. A file with no lines gets the refusal and the list, and no draft. This includes a PDF whose attached XML has no invoice lines.
- The type code must be 380 for an invoice or 381 for a credit note (a UBL file may omit it).
- `TIME_LIMIT` is answered when the read runs longer than `EINVOICE_READ_LIMIT_MS` (default 5000), and when the read worker ends during the read. It has no `details.validation`.
- When too many files wait to be read, the import answers 429 `RATE_LIMITED` with "Too many files are waiting to be read. Try again shortly." and no `Retry-After` header.

## Stored result

When a file is attached to an invoice, the server reads the uploaded bytes (never a form field) and stores one summary on the attachment row: the artefact release, the syntax, the container, the number of rules run, the failed rules with level, count and line numbers, and the two structure counts. No text of the file is stored. `GET /api/v1/invoices/:id` returns the summary of the newest invoice attachment that has one as `einvoiceCheck`, with the sentences joined by rule id and a `source` that names the file, its uploader (null in an answer to an API token) and the upload time. The invoice page shows the same card and says the file check does not block approval.

An e-invoice can be stored with no check result. For a file that the reader would take, this happens when the read runs over the time limit, the read worker ends during the read, the worker cannot start, or when the queue or the user's share of it is full. The upload itself still succeeds. If an older file of the invoice has a check, the invoice page still shows that older check.

## Licence of the files and rules

The folder `src/lib/einvoice/__fixtures__/en16931/` holds unmodified copies of test and example files of the EN 16931 validation artefacts, release 1.3.17. They are licensed under the European Union Public Licence (EUPL) version 1.2, not under the Apache License. No code of the app imports them, and they are not in the build output. See [licensing.md](licensing.md) and the [NOTICE](../NOTICE).
