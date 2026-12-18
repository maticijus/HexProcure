import { isValidIban, normalizeIban } from "@/domain/iban";
import { DomainError } from "@/lib/services/p2p/shared";

type Env = Record<string, string | undefined>;

/** The paying account of every file. Throws naming the variable, never a value. */
export function readDebtorConfig(env: Env): { name: string; iban: string } {
  const name = env.PAYMENT_DEBTOR_NAME?.trim();
  const rawIban = env.PAYMENT_DEBTOR_IBAN;
  const problem = !name
    ? "PAYMENT_DEBTOR_NAME is missing"
    : !rawIban
      ? "PAYMENT_DEBTOR_IBAN is missing"
      : !isValidIban(rawIban)
        ? "PAYMENT_DEBTOR_IBAN is not a valid IBAN"
        : null;
  if (problem) throw new DomainError("INVALID_STATE", `Payment files are not configured: ${problem}`, { rule: "DEBTOR_NOT_CONFIGURED" });
  return { name: name!, iban: normalizeIban(rawIban!) };
}
