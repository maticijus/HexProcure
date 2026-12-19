import type { RuleTemplate } from "../model";
import { EU_TEMPLATE } from "./eu";
import { UK_TEMPLATE } from "./uk";
import { US_TEMPLATE } from "./us";

export const INVOICE_RULE_TEMPLATES: Record<"eu" | "uk" | "us", RuleTemplate> = {
  eu: EU_TEMPLATE,
  uk: UK_TEMPLATE,
  us: US_TEMPLATE,
};
