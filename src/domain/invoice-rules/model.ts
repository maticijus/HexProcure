export type RuleLevel = "OFF" | "WARN" | "BLOCK";
export type SourceKind = "LAW" | "GUIDANCE" | "PRACTICE";
export type CheckKind =
  | "present"
  | "each_line_present"
  | "tax_rate_allowed"
  | "format"
  | "currency_is"
  | "tax_matches_lines"
  | "issue_date_window";

/** held: the app stores the field today. fixable: a route can correct it after the invoice is saved. */
export const FACT_FIELDS = {
  "invoice.issueDate": { held: true, fixable: true },
  "invoice.dueDate": { held: true, fixable: true },
  "invoice.number": { held: true, fixable: false },
  "invoice.currency": { held: true, fixable: false },
  "invoice.statedTaxMinor": { held: true, fixable: false },
  "line.description": { held: true, fixable: false },
  "line.quantity": { held: true, fixable: false },
  "line.unitPriceMinor": { held: true, fixable: false },
  "line.taxRateBps": { held: true, fixable: false },
  "invoice.supplyDate": { held: false, fixable: false },
  "supplier.taxId": { held: false, fixable: false },
  "supplier.legalName": { held: false, fixable: false },
  "supplier.address": { held: false, fixable: false },
  "supplier.country": { held: false, fixable: false },
} as const satisfies Record<string, { held: boolean; fixable: boolean }>;

export type FactField = keyof typeof FACT_FIELDS;

export interface IdFormat {
  prefixes?: string[];
  prefixLetters?: number;
  digits?: number;
}

export interface RuleParams {
  thresholdMinor?: number;
  thresholdCurrency?: string;
  allowedRatesBps?: number[];
  idFormat?: IdFormat;
  currency?: string;
  toleranceMinor?: number;
  maxAgeDays?: number;
  maxFutureDays?: number;
}

export interface Rule {
  key: string;
  check: { kind: CheckKind; fields: FactField[] };
  level: RuleLevel;
  params: RuleParams;
  label: string;
  source: { kind: SourceKind; cite: string | null; quote: string | null };
}

export interface RuleTemplate {
  key: "eu" | "uk" | "us";
  version: string;
  asOf: string;
  title: string;
  sources: { title: string; url: string; version: string; readOn: string }[];
  rules: Rule[];
  leftToUser: { key: string; text: string; cite: string | null }[];
}

export interface InvoiceLineFacts {
  description: string | null;
  quantity: number;
  unitPriceMinor: number;
  amountMinor: number | null;
  taxRateBps: number | null;
}

export interface InvoiceFacts {
  number: string | null;
  issueDate: string | null;
  dueDate: string | null;
  currency: string;
  statedTaxMinor: number | null;
  /** ISO calendar date. The caller supplies it; the domain reads no clock. */
  today: string;
  lines: InvoiceLineFacts[];
}

export type CheckOutcome = "PASS" | "FAIL" | "NOT_CONFIGURED" | "NOT_APPLICABLE";
export interface CheckResult {
  outcome: CheckOutcome;
  /** Failing line numbers, counted from 1. */
  lines?: number[];
}
