# Code lists of the EN 16931 code rules

No code list of the validation artefacts, release 1.3.17, is copied into this repository. The rules that need
such a list (the unit codes, the country codes, the ICD scheme list, and others) are not run; the page and the
docs name them as not checked.

The lists here are small and written by hand, or read from the platform:

- `CURRENCIES`: from `Intl.supportedValuesOf("currency")`, the source `currencyDigits` in `src/domain/money.ts` already uses
  (follows the ICU data of the running Node), plus the four ISO 4217 codes XBA, XBB, XBC and XBD that Intl leaves out.
- `TAX_CATEGORY_CODES`: ten tax category codes, fixed by what BR-CL-17 and BR-CL-18 are about.
- `VAT_DATE_CODES`: three codes per syntax, named by the rule record (Lev record `codes`).
- `MIME_CODES`: six media types, fixed strings named by the rule record (four named, two spreadsheet types), not a list from the release.

A list is a `Set` built once when the module loads. A lookup never scans.
