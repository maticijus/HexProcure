import type { RuleTemplate } from "../model";

export const US_TEMPLATE: RuleTemplate = {
  key: "us",
  version: "1",
  asOf: "2026-12-19",
  title: "US accounts payable practice",
  sources: [
    {
      title: "Instructions for the Requester of Form W-9",
      url: "https://www.irs.gov/instructions/iw9",
      version: "Revised: 03/2024",
      readOn: "2026-12-19",
    },
    {
      title: "Instructions for Forms 1099-MISC and 1099-NEC",
      url: "https://www.irs.gov/instructions/i1099mec",
      version: "Revised: 12/2026",
      readOn: "2026-12-19",
    },
    {
      title: "Publication 583, Starting a Business and Keeping Records",
      url: "https://www.irs.gov/publications/p583",
      version: "Revised: December 2024",
      readOn: "2026-12-19",
    },
  ],
  rules: [
    {
      key: "us.invoice_number",
      check: {
        kind: "present",
        fields: ["invoice.number"],
      },
      level: "WARN",
      params: {},
      label: "Practice: an invoice number is entered",
      source: {
        kind: "PRACTICE",
        cite: "Business practice",
        quote: null,
      },
    },
    {
      key: "us.issue_date",
      check: {
        kind: "present",
        fields: ["invoice.issueDate"],
      },
      level: "WARN",
      params: {},
      label: "Practice: an invoice date is entered",
      source: {
        kind: "PRACTICE",
        cite: "Business practice",
        quote: null,
      },
    },
    {
      key: "us.due_date",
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
      key: "us.line_description",
      check: {
        kind: "each_line_present",
        fields: ["line.description"],
      },
      level: "WARN",
      params: {},
      label: "Practice: every line has a description",
      source: {
        kind: "PRACTICE",
        cite: "IRS, Publication 583 (Rev. December 2024), Supporting Documents, Expenses; IRS guidance, background only",
        quote:
          "Expenses are the costs you incur (other than the cost of inventory) to carry on your business. Your supporting documents should show the amount paid and that the amount was for a business expense.",
      },
    },
    {
      key: "us.tax_amount_entered",
      check: {
        kind: "present",
        fields: ["invoice.statedTaxMinor"],
      },
      level: "WARN",
      params: {},
      label:
        "Practice: a tax amount is entered for the invoice, zero included, so that sales tax is recorded apart from the net amount",
      source: {
        kind: "PRACTICE",
        cite: "Business practice",
        quote: null,
      },
    },
    {
      key: "us.supplier_tin_on_file",
      check: {
        kind: "present",
        fields: ["supplier.taxId"],
      },
      level: "OFF",
      params: {},
      label: "Practice: a taxpayer identification number is recorded for the supplier",
      source: {
        kind: "PRACTICE",
        cite: "IRS, Instructions for the Requester of Form W-9 (Rev. March 2024), Individual Taxpayer Identification Number (ITIN); IRS guidance, background only",
        quote:
          "Form W-9 (or an acceptable substitute) is used by persons required to file information returns with the IRS to get the payee's (or other person's) correct name and TIN.",
      },
    },
    {
      key: "us.supplier_tin_format",
      check: {
        kind: "format",
        fields: ["supplier.taxId"],
      },
      level: "OFF",
      params: {
        idFormat: {
          prefixes: [""],
          digits: 9,
        },
      },
      label: "Practice: the supplier's taxpayer identification number has nine digits",
      source: {
        kind: "PRACTICE",
        cite: "IRS, Instructions for Forms 1099-MISC and 1099-NEC (Rev. December 2026), Recipient's TIN; IRS guidance, background only",
        quote:
          "Enter the recipient's TIN using hyphens in the proper format. SSNs, ITINs, and ATINs should be in the XXX-XX-XXXX format. EINs should be in the XX-XXXXXXX format.",
      },
    },
    {
      key: "us.supplier_name_address",
      check: {
        kind: "present",
        fields: ["supplier.legalName", "supplier.address"],
      },
      level: "OFF",
      params: {},
      label: "Practice: a legal name and an address are recorded for the supplier",
      source: {
        kind: "PRACTICE",
        cite: "IRS, Instructions for the Requester of Form W-9 (Rev. March 2024), Names and TINs To Use for Information Reporting; IRS guidance, background only",
        quote:
          "Show the full name and address as provided on Form W-9 on the information return filed with the IRS and on the copy furnished to the payee.",
      },
    },
    {
      key: "us.tax_matches_lines",
      check: {
        kind: "tax_matches_lines",
        fields: ["invoice.statedTaxMinor", "line.taxRateBps"],
      },
      level: "WARN",
      params: {
        toleranceMinor: 5,
      },
      label: "Practice: the tax amount entered matches the amount computed from the lines",
      source: {
        kind: "PRACTICE",
        cite: "Business practice",
        quote: null,
      },
    },
    {
      key: "us.issue_date_window",
      check: {
        kind: "issue_date_window",
        fields: ["invoice.issueDate"],
      },
      level: "WARN",
      params: {
        maxAgeDays: 365,
        maxFutureDays: 0,
      },
      label: "Practice: the invoice date is not in the future and not older than a year",
      source: {
        kind: "PRACTICE",
        cite: "Business practice",
        quote: null,
      },
    },
  ],
  leftToUser: [
    {
      key: "us.left.sales_tax",
      text: "State and local sales tax: whether it applies to the purchase and at what rate. No state or local text was read for this template, and the app does not check it.",
      cite: "State and local law, not read",
    },
    {
      key: "us.left.information_returns",
      text: "Whether payments to the supplier have to be reported on an information return, such as Form 1099-NEC or Form 1099-MISC, and the threshold for the year of payment. The app does not check this.",
      cite: "IRS, Instructions for Forms 1099-MISC and 1099-NEC (Rev. December 2026), What's New, Increase in threshold for requiring filing of certain information returns and backup withholding",
    },
    {
      key: "us.left.backup_withholding",
      text: "Whether backup withholding applies to a payment to the supplier, for example because the supplier did not give a taxpayer identification number. The app does not check this.",
      cite: "IRS, Instructions for the Requester of Form W-9 (Rev. March 2024), Purpose",
    },
    {
      key: "us.left.form_w9",
      text: "Getting a Form W-9 from the supplier. The app stores no form and does not check this.",
      cite: "IRS, Instructions for the Requester of Form W-9 (Rev. March 2024), Individual Taxpayer Identification Number (ITIN)",
    },
  ],
};
