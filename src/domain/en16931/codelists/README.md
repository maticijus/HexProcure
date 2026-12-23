# Code lists of the EN 16931 code rules

No code list of the validation artefacts, release 1.3.17, is copied into this repository. The rules that need
such a list (the unit codes, the country codes, the ICD scheme list, and others) are not run; the page and the
docs name them as not checked.

The lists here are small and written into `lists.ts`:

- `CURRENCIES`: 177 codes, written on 2026-12-23. They are the 162 codes `Intl.supportedValuesOf("currency")` gave on
  Node 22.24.0, plus 21 ISO 4217 codes that call leaves out (BOV, CHE, CHW, CLF, COU, MXV, USN, UYI, UYW, VED, XAG, XAU,
  XBA, XBB, XBC, XBD, XPD, XPT, XTS, XUA and XXX), less six withdrawn codes that were dropped: ANG, BGN, CUC, HRK, SLL
  and ZWL. The list does not follow the running Node. It is not taken from release 1.3.17.
  Known difference: CNH is not on the ISO 4217 list and is not included, so a file that uses CNH gets a BR-CL-03,
  BR-CL-04 or BR-CL-05 finding here.
  XAD is on the current ISO 4217 list (published 2026-09-17) and is not included either; release 1.3.17 of the rule
  file does not hold it, so a file that uses XAD gets a finding here as it does there.
  `currencyDigits` in `src/domain/money.ts` still reads `Intl`.
- `TAX_CATEGORY_CODES`: ten tax category codes. They follow the check constraint `invoice_lines_tax_category_check` of
  migration 0032 (`src/lib/db/schema.ts`).
- `VAT_DATE_CODES`: three codes per syntax. Source: release 1.2.3 of the EN 16931 validation artefacts (Apache License 2.0),
  where the sets are identical to those of the rules here.
- `MIME_CODES`: six media types, fixed strings. Source: release 1.2.3 of the EN 16931 validation artefacts (Apache License 2.0),
  where the set is identical. Not a list from release 1.3.17.

A list the code rules look up is a `Set` built once when the module loads (`codes.ts` builds the one of the tax categories). A lookup never scans.
