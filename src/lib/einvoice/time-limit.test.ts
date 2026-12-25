import { describe, expect, it } from "vitest";
import { EInvoiceRefusal } from "@/domain/einvoice";

describe("TIME_LIMIT refusal", () => {
  it("has its sentence", () => {
    expect(new EInvoiceRefusal("TIME_LIMIT").message).toBe("Reading the file took longer than the server allows.");
  });
});
