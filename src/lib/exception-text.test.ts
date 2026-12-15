import { describe, it, expect } from "vitest";
import { exceptionSentence } from "./exception-text";

const money = (n: number) => `EUR ${(n / 100).toFixed(2)}`;
const base = { invoiceLineIndex: 0, poLineId: "x" };

describe("exceptionSentence", () => {
  it("writes a price difference with money figures", () => {
    expect(exceptionSentence({ ...base, type: "PRICE_MISMATCH", detail: "Invoiced 9900 vs PO 8900", figures: { actual: 9900, expected: 8900 } }, money))
      .toBe("Invoiced EUR 99.00, order EUR 89.00");
  });
  it("writes quantity exceptions with plain numbers", () => {
    expect(exceptionSentence({ ...base, type: "QUANTITY_MISMATCH", detail: "d", figures: { actual: 12, expected: 10 } }, money))
      .toBe("Invoiced 12 in total, received 10");
    expect(exceptionSentence({ ...base, type: "OVER_INVOICED", detail: "d", figures: { actual: 12, expected: 10 } }, money))
      .toBe("Invoiced 12 in total, ordered 10");
  });
  it("writes amount exceptions for services with money figures", () => {
    expect(exceptionSentence({ ...base, type: "SERVICE_NOT_ACCEPTED", detail: "d", figures: { actual: 5000, expected: 0 } }, money))
      .toBe("Invoiced EUR 50.00 in total, accepted EUR 0.00");
  });
  it("explains an unmatched line without figures", () => {
    expect(exceptionSentence({ invoiceLineIndex: 1, type: "UNMATCHED_LINE", detail: "Invoice line has no PO reference" }, money))
      .toBe("This invoice line is not on the purchase order");
  });
  it("falls back to the stored sentence for rows saved before figures existed", () => {
    expect(exceptionSentence({ ...base, type: "PRICE_MISMATCH", detail: "Invoiced 9900 vs PO 8900" }, money)).toBe("Invoiced 9900 vs PO 8900");
  });
});
