import type { RuleTemplate } from "../model";

export const UK_TEMPLATE: RuleTemplate = {
  key: "uk",
  version: "1",
  asOf: "2026-12-19",
  title: "UK VAT invoice details",
  sources: [
    {
      title: "The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 14",
      url: "https://www.legislation.gov.uk/uksi/1995/2518/regulation/14",
      version:
        'Latest available (Revised). Page note: "There are currently no known outstanding effects for The Value Added Tax Regulations 1995, Section 14." Last change in the page timeline: 08/11/2021',
      readOn: "2026-12-19",
    },
    {
      title: "The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 13",
      url: "https://www.legislation.gov.uk/uksi/1995/2518/regulation/13",
      version:
        'Latest available (Revised). Page note: "There are currently no known outstanding effects for The Value Added Tax Regulations 1995, Section 13."',
      readOn: "2026-12-19",
    },
    {
      title: "The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 16",
      url: "https://www.legislation.gov.uk/uksi/1995/2518/regulation/16",
      version:
        'Latest available (Revised). Page note: "There are currently no known outstanding effects for The Value Added Tax Regulations 1995, Section 16."',
      readOn: "2026-12-19",
    },
    {
      title: "The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 16A",
      url: "https://www.legislation.gov.uk/uksi/1995/2518/regulation/16A",
      version:
        'Latest available (Revised). Page note: "There are currently no known outstanding effects for The Value Added Tax Regulations 1995, Section 16A."',
      readOn: "2026-12-19",
    },
    {
      title: "The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 20",
      url: "https://www.legislation.gov.uk/uksi/1995/2518/regulation/20",
      version:
        'Latest available (Revised). Page note: "There are currently no known outstanding effects for The Value Added Tax Regulations 1995, Section 20."',
      readOn: "2026-12-19",
    },
    {
      title: "Value Added Tax Act 1994, section 2",
      url: "https://www.legislation.gov.uk/ukpga/1994/23/section/2",
      version:
        'Page note: "up to date with all changes known to be in force on or before 17 December 2026"; one effect not yet applied: Sch. 9ZD Pt. 5A inserted by S.I. 2026/1204 reg. 3(3)',
      readOn: "2026-12-19",
    },
    {
      title: "Value Added Tax Act 1994, section 29A",
      url: "https://www.legislation.gov.uk/ukpga/1994/23/section/29A",
      version:
        'Page note: "up to date with all changes known to be in force on or before 19 December 2026"; one effect not yet applied: Sch. 9ZD Pt. 5A inserted by S.I. 2026/1204 reg. 3(3)',
      readOn: "2026-12-19",
    },
    {
      title: "Value Added Tax Act 1994, section 30",
      url: "https://www.legislation.gov.uk/ukpga/1994/23/section/30",
      version:
        'Page note: "up to date with all changes known to be in force on or before 19 December 2026"; one effect not yet applied: Sch. 9ZD Pt. 5A inserted by S.I. 2026/1204 reg. 3(3)',
      readOn: "2026-12-19",
    },
    {
      title: "HMRC, VAT guide (VAT Notice 700), sections 16 and 17",
      url: "https://www.gov.uk/guidance/vat-guide-notice-700",
      version: "Last updated: 25 November 2026",
      readOn: "2026-12-19",
    },
    {
      title: "GOV.UK, Register for VAT: How to register",
      url: "https://www.gov.uk/register-for-vat/how-register-for-vat",
      version: "no date shown on the page; the GOV.UK content API (same host) gives public_updated_at 2024-10-10",
      readOn: "2026-12-19",
    },
  ],
  rules: [
    {
      key: "uk.invoice_number",
      check: {
        kind: "present",
        fields: ["invoice.number"],
      },
      level: "WARN",
      params: {},
      label: "An invoice number is entered",
      source: {
        kind: "LAW",
        cite: "The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 14(1)(a)",
        quote:
          "Subject to paragraph (2) below and regulation 16 [...] and save as the Commissioners may otherwise allow, a registered person providing a VAT invoice in accordance with regulation 13 shall state thereon the following particulars[long dash] (a) a sequential number based on one or more series which uniquely identifies the document",
      },
    },
    {
      key: "uk.time_of_supply",
      check: {
        kind: "present",
        fields: ["invoice.supplyDate"],
      },
      level: "OFF",
      params: {},
      label: "A time of supply is entered for the invoice",
      source: {
        kind: "LAW",
        cite: "The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 14(1)(b)",
        quote:
          "Subject to paragraph (2) below and regulation 16 [...] and save as the Commissioners may otherwise allow, a registered person providing a VAT invoice in accordance with regulation 13 shall state thereon the following particulars[long dash] [...] (b) the time of the supply",
      },
    },
    {
      key: "uk.issue_date",
      check: {
        kind: "present",
        fields: ["invoice.issueDate"],
      },
      level: "WARN",
      params: {},
      label: "An issue date is entered for the invoice",
      source: {
        kind: "LAW",
        cite: "The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 14(1)(c)",
        quote:
          "Subject to paragraph (2) below and regulation 16 [...] and save as the Commissioners may otherwise allow, a registered person providing a VAT invoice in accordance with regulation 13 shall state thereon the following particulars[long dash] [...] (c) the date of the issue of the document",
      },
    },
    {
      key: "uk.supplier_name_address",
      check: {
        kind: "present",
        fields: ["supplier.legalName", "supplier.address"],
      },
      level: "OFF",
      params: {},
      label: "A name and an address are recorded for the supplier",
      source: {
        kind: "LAW",
        cite: "The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 14(1)(d)",
        quote:
          "Subject to paragraph (2) below and regulation 16 [...] and save as the Commissioners may otherwise allow, a registered person providing a VAT invoice in accordance with regulation 13 shall state thereon the following particulars[long dash] [...] (d) the name, address and registration number of the supplier",
      },
    },
    {
      key: "uk.supplier_vat_number",
      check: {
        kind: "present",
        fields: ["supplier.taxId"],
      },
      level: "OFF",
      params: {},
      label: "A VAT registration number is recorded for the supplier",
      source: {
        kind: "LAW",
        cite: "The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 14(1)(d)",
        quote:
          "Subject to paragraph (2) below and regulation 16 [...] and save as the Commissioners may otherwise allow, a registered person providing a VAT invoice in accordance with regulation 13 shall state thereon the following particulars[long dash] [...] (d) the name, address and registration number of the supplier",
      },
    },
    {
      key: "uk.supplier_vat_number_format",
      check: {
        kind: "format",
        fields: ["supplier.taxId"],
      },
      level: "OFF",
      params: {
        idFormat: {
          prefixes: ["GB", "XI", ""],
          digits: 9,
        },
      },
      label:
        "Practice: the supplier's VAT registration number has nine digits, with or without the letters GB or XI in front",
      source: {
        kind: "PRACTICE",
        cite: 'Business practice; background: GOV.UK, Register for VAT: How to register, "After you register"; The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 14(2)(b)',
        quote:
          "After you've registered for VAT you'll get: a 9-digit VAT registration number which you must include on all invoices you raise [...] where a registered person who is identified for the purposes of VAT in Northern Ireland provides a person in another member State with a VAT invoice or any document that refers to a VAT invoice and is intended to amend it, he must ensure that it states thereon the following particulars[long dash] [...] (b) the letters \"XI\" as a prefix to his registration number",
      },
    },
    {
      key: "uk.line_description",
      check: {
        kind: "each_line_present",
        fields: ["line.description"],
      },
      level: "WARN",
      params: {},
      label: "Every line has a description",
      source: {
        kind: "LAW",
        cite: "The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 14(1)(g)",
        quote:
          "Subject to paragraph (2) below and regulation 16 [...] and save as the Commissioners may otherwise allow, a registered person providing a VAT invoice in accordance with regulation 13 shall state thereon the following particulars[long dash] [...] (g) a description sufficient to identify the goods or services supplied",
      },
    },
    {
      key: "uk.line_quantity_rate",
      check: {
        kind: "each_line_present",
        fields: ["line.quantity", "line.taxRateBps"],
      },
      level: "WARN",
      params: {},
      label:
        "Every line has a VAT rate, and a quantity of the goods or an extent of the services in its quantity field",
      source: {
        kind: "LAW",
        cite: "The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 14(1)(h)",
        quote:
          "Subject to paragraph (2) below and regulation 16 [...] and save as the Commissioners may otherwise allow, a registered person providing a VAT invoice in accordance with regulation 13 shall state thereon the following particulars[long dash] [...] (h) for each description, the quantity of the goods or the extent of the services, and the rate of VAT and the amount payable, excluding VAT, expressed in any currency",
      },
    },
    {
      key: "uk.vat_total",
      check: {
        kind: "present",
        fields: ["invoice.statedTaxMinor"],
      },
      level: "WARN",
      params: {},
      label: "The total VAT of the invoice is entered",
      source: {
        kind: "LAW",
        cite: "The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 14(1)(l)",
        quote:
          "Subject to paragraph (2) below and regulation 16 [...] and save as the Commissioners may otherwise allow, a registered person providing a VAT invoice in accordance with regulation 13 shall state thereon the following particulars[long dash] [...] (l) the total amount of VAT chargeable, expressed in sterling",
      },
    },
    {
      key: "uk.vat_in_sterling",
      check: {
        kind: "currency_is",
        fields: ["invoice.currency"],
      },
      level: "WARN",
      params: {
        currency: "GBP",
      },
      label:
        "The invoice is in pounds sterling; an invoice in another currency is flagged so that a person checks the VAT total in sterling on the document",
      source: {
        kind: "LAW",
        cite: "The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 14(1)(h), (i) and (l)",
        quote:
          "Subject to paragraph (2) below and regulation 16 [...] and save as the Commissioners may otherwise allow, a registered person providing a VAT invoice in accordance with regulation 13 shall state thereon the following particulars[long dash] [...] (h) for each description, [...] the amount payable, excluding VAT, expressed in any currency, (i) the gross total amount payable, excluding VAT, expressed in any currency, [...] (l) the total amount of VAT chargeable, expressed in sterling",
      },
    },
    {
      key: "uk.unit_price",
      check: {
        kind: "each_line_present",
        fields: ["line.unitPriceMinor"],
      },
      level: "WARN",
      params: {},
      label: "Every line has a unit price",
      source: {
        kind: "LAW",
        cite: "The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 14(1)(m)",
        quote:
          "Subject to paragraph (2) below and regulation 16 [...] and save as the Commissioners may otherwise allow, a registered person providing a VAT invoice in accordance with regulation 13 shall state thereon the following particulars[long dash] [...] (m) the unit price",
      },
    },
    {
      key: "uk.allowed_rates",
      check: {
        kind: "tax_rate_allowed",
        fields: ["line.taxRateBps"],
      },
      level: "WARN",
      params: {
        allowedRatesBps: [2000, 500, 0],
      },
      label: "Every VAT rate on the invoice is on your list of rates; the list ships with 20%, 5% and 0%",
      source: {
        kind: "LAW",
        cite: "Value Added Tax Act 1994, sections 2(1), 29A(1) and 30(1)",
        quote:
          "Subject to the following provisions and to the provisions of section 29A of this section [...], VAT shall be charged at the rate of 20 per cent [...] VAT charged on[long dash] (a) any supply that is of a description for the time being specified in Schedule 7A, or (b) any equivalent [...] importation, shall be charged at the rate of 5 per cent [...] Where a taxable person supplies goods or services and the supply is zero-rated, [...] the rate at which VAT is treated as charged on the supply shall be nil",
      },
    },
    {
      key: "uk.due_date",
      check: {
        kind: "present",
        fields: ["invoice.dueDate"],
      },
      level: "WARN",
      params: {},
      label: "Practice: a due date is entered for the invoice",
      source: {
        kind: "PRACTICE",
        cite: "Business practice",
        quote: null,
      },
    },
    {
      key: "uk.tax_matches_lines",
      check: {
        kind: "tax_matches_lines",
        fields: ["invoice.statedTaxMinor", "line.taxRateBps"],
      },
      level: "WARN",
      params: {
        toleranceMinor: 5,
      },
      label:
        "Practice: the VAT total entered matches the amount computed from the lines, within the tolerance of this rule",
      source: {
        kind: "PRACTICE",
        cite: "Business practice",
        quote: null,
      },
    },
    {
      key: "uk.issue_date_window",
      check: {
        kind: "issue_date_window",
        fields: ["invoice.issueDate"],
      },
      level: "WARN",
      params: {
        maxAgeDays: 365,
        maxFutureDays: 0,
      },
      label: "Practice: the issue date is not in the future and not older than a year",
      source: {
        kind: "PRACTICE",
        cite: "Business practice",
        quote: null,
      },
    },
  ],
  leftToUser: [
    {
      key: "uk.left.supplier_registered",
      text: "Whether the supplier is registered for VAT. Regulation 13(1) puts the duty to provide a VAT invoice on a registered person, for example one who makes a taxable supply in the United Kingdom to a taxable person.",
      cite: "The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 13(1)",
    },
    {
      key: "uk.left.no_invoice_required",
      text: "Whether the supply needs a VAT invoice at all. Regulation 20 says that regulations 13, 14, 15, 16, 17, 18 and 19 do not apply to some supplies made in the United Kingdom, among them a zero-rated supply other than a supply for the purposes of an acquisition in another member State.",
      cite: "The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 20(a)",
    },
    {
      key: "uk.left.sequential_number",
      text: "That the invoice numbers of the supplier are sequential and unique. The app checks only that a number is entered. Regulation 14(1)(a) names a sequential number based on one or more series which uniquely identifies the document.",
      cite: "The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 14(1)(a)",
    },
    {
      key: "uk.left.customer_name_address",
      text: "Your own name and address on the document. Regulation 14(1)(e) names the name and address of the person to whom the goods or services are supplied.",
      cite: "The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 14(1)(e)",
    },
    {
      key: "uk.left.amounts_excluding_vat",
      text: "The amount payable excluding VAT for each description, and the gross total amount payable excluding VAT, as the document states them. Regulation 14(1)(h) and (i) name both.",
      cite: "The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 14(1)(h) and (i)",
    },
    {
      key: "uk.left.cash_discount",
      text: "The rate of any cash discount offered. Regulation 14(1)(j) names it.",
      cite: "The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 14(1)(j)",
    },
    {
      key: "uk.left.references",
      text: 'The references "margin scheme: works of art", "margin scheme: antiques or collectors\' items", "margin scheme: second-hand goods", "margin scheme: tour operators", "reverse charge" and "free zone", where the supply falls under them. Regulation 14(1)(n), (o) and (p) name them.',
      cite: "The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 14(1)(n), (o) and (p)",
    },
    {
      key: "uk.left.exempt_zero_rated",
      text: "Exempt and zero-rated goods or services shown apart from other supplies on the document, with a separate gross total for each supply and rate. Regulation 14(4) names this.",
      cite: "The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 14(4)",
    },
    {
      key: "uk.left.simplified_invoice",
      text: "Whether a shorter invoice is enough. Where the consideration for a supply does not exceed £250, regulation 16A lets the VAT invoice contain fewer particulars, and regulation 16 does the same for a retailer; where the supplier is identified for VAT in Northern Ireland, only for a supply other than to a person in another member State. The app does not know the value or kind of supply and applies the same rules to every invoice.",
      cite: "The Value Added Tax Regulations 1995 (SI 1995/2518), regulations 16(1) and 16A",
    },
    {
      key: "uk.left.northern_ireland",
      text: 'Invoices from a supplier identified for VAT in Northern Ireland to a person in another member State. Regulation 14(2) sets other particulars for them, among them the letters "XI" as a prefix to the supplier registration number.',
      cite: "The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 14(2)",
    },
    {
      key: "uk.left.vat_total_in_sterling",
      text: "The VAT total in sterling when the invoice is in another currency. The app holds one currency per invoice. Regulation 14(1)(l) names the total amount of VAT chargeable, expressed in sterling.",
      cite: "The Value Added Tax Regulations 1995 (SI 1995/2518), regulation 14(1)(l)",
    },
    {
      key: "uk.left.rate_applies",
      text: "Which VAT rate applies to each supply. The app does not decide it; the rate list only says which rates may appear. The 5 per cent rate applies to supplies of a description in Schedule 7A. A supply is zero-rated, among other cases, where the goods or services or the supply are of a description in Schedule 8.",
      cite: "Value Added Tax Act 1994, sections 29A(1) and 30(2)",
    },
  ],
};
