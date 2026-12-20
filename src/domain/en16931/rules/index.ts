import type { En16931Rule } from "../model";
import { CALC_RULES } from "./calc";
import { CODE_RULES } from "./codes";
import { CORE_RULES } from "./core";
import { VAT_RULES } from "./vat";

export const EN16931_RULES: En16931Rule[] = [...CORE_RULES, ...CALC_RULES, ...VAT_RULES, ...CODE_RULES];
