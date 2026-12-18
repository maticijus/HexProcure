import { isValidIban, normalizeIban } from "@/domain/iban";
import { sepaText } from "@/domain/sepa-text";
import { DomainError } from "@/lib/services/p2p/shared";

type Env = Record<string, string | undefined>;

/** The paying account of every file. Throws naming the variable, never a value. */
export function readDebtorConfig(env: Env): { name: string; iban: string } {
  const name = env.PAYMENT_DEBTOR_NAME?.trim().slice(0, 500);
  const rawIban = env.PAYMENT_DEBTOR_IBAN;
  let problem: string | null = null;
  if (!name) problem = "PAYMENT_DEBTOR_NAME is missing";
  else if (sepaText(name, 70) === "") problem = "PAYMENT_DEBTOR_NAME has no character a payment file allows";
  else if (!rawIban) problem = "PAYMENT_DEBTOR_IBAN is missing";
  else if (!isValidIban(rawIban)) problem = "PAYMENT_DEBTOR_IBAN is not a valid IBAN";
  if (problem) throw new DomainError("INVALID_STATE", `Payment files are not configured: ${problem}`, { rule: "DEBTOR_NOT_CONFIGURED" });
  return { name: name!, iban: normalizeIban(rawIban!) };
}
