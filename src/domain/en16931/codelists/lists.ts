// Code lists of the code rules. No list of release 1.3.17 of the validation artefacts is copied here (see README.md):
// each list is one the repository already holds, or a handful of codes fixed by what the rule is about.

/** The ISO 4217 alpha-3 codes of BR-CL-03 to BR-CL-05, written here so the answer does not follow the ICU data of the
 *  running Node (see README.md). CNH is not on the ISO 4217 list and is not included. */
export const CURRENCIES: ReadonlySet<string> = new Set(
  `
  AED AFN ALL AMD AOA ARS AUD AWG AZN BAM BBD BDT BHD BIF BMD BND
  BOB BOV BRL BSD BTN BWP BYN BZD CAD CDF CHE CHF CHW CLF CLP CNY
  COP COU CRC CUP CVE CZK DJF DKK DOP DZD EGP ERN ETB EUR FJD FKP
  GBP GEL GHS GIP GMD GNF GTQ GYD HKD HNL HTG HUF IDR ILS INR IQD
  IRR ISK JMD JOD JPY KES KGS KHR KMF KPW KRW KWD KYD KZT LAK LBP
  LKR LRD LSL LYD MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN
  MXV MYR MZN NAD NGN NIO NOK NPR NZD OMR PAB PEN PGK PHP PKR PLN
  PYG QAR RON RSD RUB RWF SAR SBD SCR SDG SEK SGD SHP SLE SOS SRD
  SSP STN SVC SYP SZL THB TJS TMT TND TOP TRY TTD TWD TZS UAH UGX
  USD USN UYI UYU UYW UZS VED VES VND VUV WST XAF XAG XAU XBA XBB
  XBC XBD XCD XCG XDR XOF XPD XPF XPT XSU XTS XUA XXX YER ZAR ZMW
  ZWG
`
    .trim()
    .split(/\s+/),
);

/** The ten tax category codes of UNCL 5305 that the invoice rules know (BR-CL-17, BR-CL-18). */
export const TAX_CATEGORY_CODES = ["S", "Z", "E", "AE", "K", "G", "O", "L", "M", "B"] as const;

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
