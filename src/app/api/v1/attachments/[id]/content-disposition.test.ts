import { describe, expect, it } from "vitest";
import { attachmentDisposition } from "./content-disposition";

describe("attachmentDisposition", () => {
  it("sends a plain name in both forms", () => {
    expect(attachmentDisposition("invoice.xml")).toBe(`attachment; filename="invoice.xml"; filename*=UTF-8''invoice.xml`);
  });

  it("replaces quotes, backslashes and everything outside printable ASCII in the fallback", () => {
    expect(attachmentDisposition('a"b\\c\td\u007fe\u00e9\u{1F600}.xml')).toContain('filename="a_b_c_d_e__.xml";');
  });

  it("percent-encodes every character that RFC 5987 does not allow bare", () => {
    expect(attachmentDisposition(`a b'(c)*;".xml`).split("filename*=")[1]).toBe(
      "UTF-8''a%20b%27%28c%29%2A%3B%22.xml",
    );
  });
});
