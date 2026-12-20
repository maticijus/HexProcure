# Code lists of the EN 16931 code rules

No code list of the validation artefacts, release 1.3.17, is copied into this repository. The rules that need
such a list (the unit codes, the country codes, the ICD scheme list, and others) are not run; the page and the
docs name them as not checked.

The lists here are small and written by hand, or read from the platform:

- `CURRENCIES`: `Intl.supportedValuesOf("currency")`, the source `currencyDigits` in `src/domain/money.ts` already uses.
  The set follows the ICU data of the Node version that runs the code.
- `TAX_CATEGORY_CODES`: ten tax category codes.
- `VAT_DATE_CODES`: three codes per syntax.
- `MIME_CODES`: six media types.

A list is a `Set` built once when the module loads. A lookup never scans.
