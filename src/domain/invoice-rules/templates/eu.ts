import type { RuleTemplate } from "../model";

export const EU_TEMPLATE: RuleTemplate = {
  key: "eu",
  version: "1",
  asOf: "2026-12-19",
  title: "EU invoice details (VAT Directive)",
  sources: [
    {
      title:
        "Council Directive 2006/112/EC of 28 November 2006 on the common system of value added tax, consolidated text",
      url: "https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:02006L0112-20250414",
      version: "02006L0112 [long dash] EN [long dash] 14.04.2025 [long dash] 031.001",
      readOn: "2026-12-19",
    },
  ],
  rules: [
    {
      key: "eu.issue_date",
      check: {
        kind: "present",
        fields: ["invoice.issueDate"],
      },
      level: "WARN",
      params: {},
      label: "An issue date is entered for the invoice",
      source: {
        kind: "LAW",
        cite: "Directive 2006/112/EC, Article 226(1)",
        quote:
          "Without prejudice to the particular provisions laid down in this Directive, only the following details are required for VAT purposes on invoices issued pursuant to Articles 220 and 221: (1) the date of issue;",
      },
    },
    {
      key: "eu.invoice_number",
      check: {
        kind: "present",
        fields: ["invoice.number"],
      },
      level: "WARN",
      params: {},
      label: "An invoice number is entered",
      source: {
        kind: "LAW",
        cite: "Directive 2006/112/EC, Article 226(2)",
        quote:
          "[...] only the following details are required for VAT purposes on invoices issued pursuant to Articles 220 and 221: [...] (2) a sequential number, based on one or more series, which uniquely identifies the invoice;",
      },
    },
    {
      key: "eu.supplier_vat_id",
      check: {
        kind: "present",
        fields: ["supplier.taxId"],
      },
      level: "OFF",
      params: {},
      label: "A VAT identification number is recorded for the supplier",
      source: {
        kind: "LAW",
        cite: "Directive 2006/112/EC, Article 226(3)",
        quote:
          "[...] only the following details are required for VAT purposes on invoices issued pursuant to Articles 220 and 221: [...] (3) the VAT identification number referred to in Article 214 under which the taxable person supplied the goods or services;",
      },
    },
    {
      key: "eu.supplier_vat_id_prefix",
      check: {
        kind: "format",
        fields: ["supplier.taxId"],
      },
      level: "OFF",
      params: {
        idFormat: {
          prefixLetters: 2,
        },
      },
      label: "The VAT identification number recorded for the supplier starts with two letters",
      source: {
        kind: "LAW",
        cite: "Directive 2006/112/EC, Article 215",
        quote:
          "Each individual VAT identification number shall have a prefix in accordance with ISO code 3166 [long dash] alpha 2 [long dash] by which the Member State of issue may be identified. Nevertheless, Greece may use the prefix 'EL'. The prefix 'XI' shall be used for Northern Ireland.",
      },
    },
    {
      key: "eu.supplier_name_address",
      check: {
        kind: "present",
        fields: ["supplier.legalName", "supplier.address"],
      },
      level: "OFF",
      params: {},
      label: "A full name and an address are recorded for the supplier",
      source: {
        kind: "LAW",
        cite: "Directive 2006/112/EC, Article 226(5)",
        quote:
          "[...] only the following details are required for VAT purposes on invoices issued pursuant to Articles 220 and 221: [...] (5) the full name and address of the taxable person and of the customer;",
      },
    },
    {
      key: "eu.line_description",
      check: {
        kind: "each_line_present",
        fields: ["line.description", "line.quantity"],
      },
      level: "WARN",
      params: {},
      label: "Every line has a description and a quantity",
      source: {
        kind: "LAW",
        cite: "Directive 2006/112/EC, Article 226(6)",
        quote:
          "[...] only the following details are required for VAT purposes on invoices issued pursuant to Articles 220 and 221: [...] (6) the quantity and nature of the goods supplied or the extent and nature of the services rendered;",
      },
    },
    {
      key: "eu.supply_date",
      check: {
        kind: "present",
        fields: ["invoice.supplyDate"],
      },
      level: "OFF",
      params: {},
      label:
        "A supply date is entered for the invoice. The app asks for it on every invoice; the Directive asks for it only in so far as that date can be determined and differs from the date of issue.",
      source: {
        kind: "LAW",
        cite: "Directive 2006/112/EC, Article 226(7)",
        quote:
          "[...] only the following details are required for VAT purposes on invoices issued pursuant to Articles 220 and 221: [...] (7) the date on which the supply of goods or services was made or completed or the date on which the payment on account referred to in points (4) and (5) of Article 220 was made, in so far as that date can be determined and differs from the date of issue of the invoice;",
      },
    },
    {
      key: "eu.unit_price",
      check: {
        kind: "each_line_present",
        fields: ["line.unitPriceMinor"],
      },
      level: "WARN",
      params: {},
      label: "Every line has a unit price, which the app treats as the price without VAT",
      source: {
        kind: "LAW",
        cite: "Directive 2006/112/EC, Article 226(8)",
        quote:
          "[...] only the following details are required for VAT purposes on invoices issued pursuant to Articles 220 and 221: [...] (8) the taxable amount per rate or exemption, the unit price exclusive of VAT and any discounts or rebates if they are not included in the unit price;",
      },
    },
    {
      key: "eu.vat_rate",
      check: {
        kind: "each_line_present",
        fields: ["line.taxRateBps"],
      },
      level: "WARN",
      params: {},
      label: "Every line has a VAT rate entered",
      source: {
        kind: "LAW",
        cite: "Directive 2006/112/EC, Article 226(9)",
        quote:
          "[...] only the following details are required for VAT purposes on invoices issued pursuant to Articles 220 and 221: [...] (9) the VAT rate applied;",
      },
    },
    {
      key: "eu.vat_amount",
      check: {
        kind: "present",
        fields: ["invoice.statedTaxMinor"],
      },
      level: "WARN",
      params: {},
      label:
        "The VAT amount of the invoice is entered. The app asks for it on every invoice; the Directive does not ask for it where a special arrangement is applied under which the Directive excludes that detail.",
      source: {
        kind: "LAW",
        cite: "Directive 2006/112/EC, Article 226(10)",
        quote:
          "[...] only the following details are required for VAT purposes on invoices issued pursuant to Articles 220 and 221: [...] (10) the VAT amount payable, except where a special arrangement is applied under which, in accordance with this Directive, such a detail is excluded;",
      },
    },
    {
      key: "eu.vat_currency",
      check: {
        kind: "currency_is",
        fields: ["invoice.currency"],
      },
      level: "WARN",
      params: {},
      label:
        "The invoice is in the currency set in this rule. An invoice in another currency is flagged so that a person checks on the document that the VAT amount is shown in the national currency of the member state.",
      source: {
        kind: "LAW",
        cite: "Directive 2006/112/EC, Article 230",
        quote:
          "The amounts which appear on the invoice may be expressed in any currency, provided that the amount of VAT payable or to be adjusted is expressed in the national currency of the Member State, using the conversion rate mechanism provided for in Article 91.",
      },
    },
    {
      key: "eu.allowed_rates",
      check: {
        kind: "tax_rate_allowed",
        fields: ["line.taxRateBps"],
      },
      level: "WARN",
      params: {
        allowedRatesBps: [],
      },
      label: "Practice: every VAT rate on the invoice is on your list of rates",
      source: {
        kind: "PRACTICE",
        cite: null,
        quote: null,
      },
    },
    {
      key: "eu.due_date",
      check: {
        kind: "present",
        fields: ["invoice.dueDate"],
      },
      level: "WARN",
      params: {},
      label: "Practice: a due date is entered for the invoice",
      source: {
        kind: "PRACTICE",
        cite: null,
        quote: null,
      },
    },
    {
      key: "eu.tax_matches_lines",
      check: {
        kind: "tax_matches_lines",
        fields: ["invoice.statedTaxMinor", "line.taxRateBps"],
      },
      level: "WARN",
      params: {
        toleranceMinor: 5,
      },
      label:
        "Practice: the VAT amount entered matches the amount computed from the lines, within the tolerance set in this rule",
      source: {
        kind: "PRACTICE",
        cite: null,
        quote: null,
      },
    },
    {
      key: "eu.issue_date_window",
      check: {
        kind: "issue_date_window",
        fields: ["invoice.issueDate"],
      },
      level: "WARN",
      params: {
        maxAgeDays: 365,
        maxFutureDays: 0,
      },
      label:
        "Practice: the issue date lies inside the window set in this rule, which starts as not in the future and not older than 365 days",
      source: {
        kind: "PRACTICE",
        cite: null,
        quote: null,
      },
    },
  ],
  leftToUser: [
    {
      key: "eu.left.who_issues",
      text: "Whether the document is an invoice that a taxable person issues under Article 220 or 221, for example for a supply to another taxable person or to a non-taxable legal person. Article 226 lists the details required for VAT purposes on such invoices. Under Article 220(2), and without prejudice to Article 221(2), no invoice is required for the exempt services of Article 135(1)(a) to (g); Article 221(2) lets a member state require one from a taxable person established in its territory, or with a fixed establishment there from which the supply is made, for such services made in that territory or outside the Community.",
      cite: "Directive 2006/112/EC, Articles 226 (opening words), 220(1), 220(2) and 221(2)",
    },
    {
      key: "eu.left.member_state",
      text: "Which member state sets the invoicing rules for the supply, and the national rules of that state. As a rule it is the member state where the supply is deemed to be made; Article 219a(2) sets exceptions. This template covers the Directive only.",
      cite: "Directive 2006/112/EC, Article 219a(1) and (2)",
    },
    {
      key: "eu.left.customer_vat_id",
      text: "The VAT identification number of your business on the document, where your business is liable for payment of the VAT on the supply or receives a supply of goods under Article 138, and where a member state requires it in other cases.",
      cite: "Directive 2006/112/EC, Articles 226(4) and 227",
    },
    {
      key: "eu.left.customer_name_address",
      text: "The full name and address of your business on the document.",
      cite: "Directive 2006/112/EC, Article 226(5)",
    },
    {
      key: "eu.left.sequential_number",
      text: "That the invoice number is a sequential number, based on one or more series, which uniquely identifies the invoice. The app checks only that a number is entered.",
      cite: "Directive 2006/112/EC, Article 226(2)",
    },
    {
      key: "eu.left.amounts_per_rate",
      text: "The taxable amount per rate or exemption as the document states it, that the unit price on the document is exclusive of VAT, and any discounts or rebates not included in the unit price.",
      cite: "Directive 2006/112/EC, Article 226(8)",
    },
    {
      key: "eu.left.mentions",
      text: 'The mentions "Cash accounting", "Self-billing" and "Reverse charge" on the document, in the cases where Article 226 calls for them.',
      cite: "Directive 2006/112/EC, Article 226, points (7a), (10a) and (11a)",
    },
    {
      key: "eu.left.exemption_reference",
      text: "Where the supply is exempt, a reference on the document to the provision that exempts it, or another reference that shows that the supply is exempt.",
      cite: "Directive 2006/112/EC, Article 226(11)",
    },
    {
      key: "eu.left.special_cases",
      text: "The details for the supply of a new means of transport, for the margin schemes of Article 226 points (13) and (14), and for a tax representative who is liable for payment of VAT.",
      cite: "Directive 2006/112/EC, Article 226(12) to (15)",
    },
    {
      key: "eu.left.reverse_charge_omission",
      text: "Whether the supplier is not established in the member state where the tax is due, or its establishment there does not intervene in the supply, while your business is liable for payment of the VAT. Such a supplier may omit the details of Article 226 points (8), (9) and (10) and state the taxable amount instead. The app does not know this and still runs its unit price, VAT rate and VAT amount rules on such an invoice.",
      cite: "Directive 2006/112/EC, Article 226a",
    },
    {
      key: "eu.left.simplified_invoice",
      text: "Whether a simplified invoice is allowed, with the shorter list of details of Article 226b. Member states allow one where the amount is not higher than EUR 100 or the equivalent in national currency, for a document treated as an invoice under Article 219, or where the supplier benefits from the exemption for small enterprises of Article 284, except in the cases of Article 220a(2). After consulting the VAT Committee, a member state may also allow the shorter list in the cases of Article 238(1), for example above EUR 100 and up to EUR 400, except in the cases of Article 238(3). The app applies its full list to every invoice.",
      cite: "Directive 2006/112/EC, Articles 220a, 226b and 238(1) and (3)",
    },
    {
      key: "eu.left.vat_national_currency",
      text: "Where the amounts are in another currency, that the VAT amount on the document is expressed in the national currency of the member state, converted as Article 91 provides. The app does not convert currencies.",
      cite: "Directive 2006/112/EC, Article 230",
    },
  ],
};
