import { describe, it, expect } from "vitest";
import { parseContractInput } from "./contracts-input";
import { parseSupplierInput } from "./master-data/suppliers";

const valid = {
  supplierId: "11111111-1111-4111-8111-111111111111",
  title: "Cloud hosting",
  type: "SERVICE",
  startDate: "2026-01-01",
  ownerUserId: "22222222-2222-4222-8222-222222222222",
};

describe("single-line text reaches mail headers", () => {
  it("accepts a plain contract title and turns tabs into spaces", () => {
    expect(parseContractInput({ ...valid, title: "Cloud\thosting" }).title).toBe("Cloud hosting");
  });

  it.each(["a\r\nBcc: x@evil.test", "a\nb", "a\rb", "a\u0000b"])("rejects control characters in a contract title: %j", (title) => {
    expect(() => parseContractInput({ ...valid, title })).toThrow(/title must not contain control characters/);
  });

  it.each(["Acme\r\nBcc: x@evil.test", "Acme\nGmbH"])("rejects control characters in a supplier name: %j", (name) => {
    expect(() => parseSupplierInput({ name, email: "" })).toThrow(/name must not contain control characters/);
  });
});
