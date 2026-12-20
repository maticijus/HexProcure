// Code lists of the code rules. No list of release 1.3.17 of the validation artefacts is copied here (see README.md):
// each list is one the repository already holds, or a handful of codes fixed by what the rule is about.

/** ISO 4217 alpha-3 codes of the platform, the same source `currencyDigits` in src/domain/money.ts reads, plus the
 *  current ISO 4217 codes the platform leaves out. Built once. */
export const CURRENCIES: ReadonlySet<string> = new Set([
  ...Intl.supportedValuesOf("currency"),
  // Current codes of the ISO 4217 list that Intl leaves out: fund codes, bond market units, precious metals,
  // a unit of account, the testing code and the no currency code. CNH is not on the ISO 4217 list and is not added.
  ..."BOV CHE CHW CLF COU MXV USN UYI UYW VED XAG XAU XBA XBB XBC XBD XPD XPT XTS XUA XXX".split(
    " ",
  ),
]);

/** The ten tax category codes of UNCL 5305 that the invoice rules know (BR-CL-17, BR-CL-18). */
export const TAX_CATEGORY_CODES: ReadonlySet<string> = new Set([
  "S",
  "Z",
  "E",
  "AE",
  "K",
  "G",
  "O",
  "L",
  "M",
  "B",
]);

/** The VAT point date codes the rule allows: UNTDID 2005 in UBL, UNTDID 2475 in CII (BR-CL-06). */
export const VAT_DATE_CODES: Readonly<
  Record<"UBL" | "CII", ReadonlySet<string>>
> = {
  UBL: new Set(["3", "35", "432"]),
  CII: new Set(["5", "29", "72"]),
};

/** The media types an attachment may carry (BR-CL-24): four named by the rule and the two spreadsheet types. */
export const MIME_CODES: ReadonlySet<string> = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "text/csv",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.oasis.opendocument.spreadsheet",
]);
