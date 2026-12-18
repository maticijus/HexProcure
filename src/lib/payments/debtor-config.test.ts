import { describe, expect, it } from "vitest";
import { testIban } from "@/lib/testing/iban";
import { DomainError } from "@/lib/services/p2p";
import { readDebtorConfig } from "./debtor-config";

const IBAN = testIban("DE", "000000000000000002");

describe("readDebtorConfig", () => {
  it("returns the name and the normalised IBAN", () => {
    expect(readDebtorConfig({ PAYMENT_DEBTOR_NAME: "Hex Buyer", PAYMENT_DEBTOR_IBAN: ` ${IBAN.toLowerCase()} ` })).toEqual({ name: "Hex Buyer", iban: IBAN });
  });

  it("an export without the debtor variables is refused and names no value", () => {
    const cases = [{}, { PAYMENT_DEBTOR_NAME: "Hex Buyer" }, { PAYMENT_DEBTOR_IBAN: IBAN }, { PAYMENT_DEBTOR_NAME: "Hex Buyer", PAYMENT_DEBTOR_IBAN: "DE00BAD" }, { PAYMENT_DEBTOR_NAME: "\u65e5\u672c\u8a9e", PAYMENT_DEBTOR_IBAN: IBAN }];
    for (const env of cases) {
      const err = (() => {
        try {
          readDebtorConfig(env);
        } catch (e) {
          return e;
        }
      })();
      expect(err).toBeInstanceOf(DomainError);
      expect((err as DomainError).code).toBe("INVALID_STATE");
      expect((err as DomainError).details).toEqual({ rule: "DEBTOR_NOT_CONFIGURED" });
      expect((err as DomainError).message).toMatch(/PAYMENT_DEBTOR_(NAME|IBAN)/);
      expect((err as DomainError).message).not.toContain(IBAN);
      expect((err as DomainError).message).not.toContain("Hex Buyer");
      expect((err as DomainError).message).not.toContain("BAD");
    }
  });
});
