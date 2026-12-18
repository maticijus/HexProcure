import { describe, expect, it } from "vitest";
import { sepaId, sepaText, xmlText } from "./sepa-text";

const ALLOWED = /^[a-zA-Z0-9/\-?:().,'+ ]*$/;

describe("sepaText", () => {
  it("keeps allowed characters and collapses and trims spaces", () => {
    expect(sepaText("  Acme   Ltd. (EU) +1/2 - a?b:c,d'e  ", 70)).toBe("Acme Ltd. (EU) +1/2 - a?b:c,d'e");
  });

  it("drops combining marks and maps letters NFD leaves whole", () => {
    expect(sepaText("Žluťoučký kůň Ünder Çé", 70)).toBe("Zlutoucky kun Under Ce");
    expect(sepaText("Straße Ææ Øø Łł Đđ", 70)).toBe("Strasse AEae Oo Ll Dd");
  });

  it("turns every other character into a space", () => {
    expect(sepaText("a&b<c>d\"e;f_g@h#i\u0000j\tk\nl", 70)).toBe("a b c d e f g h i j k l");
    expect(ALLOWED.test(sepaText("日本語 \u{1F600} \u20AC x", 70))).toBe(true);
  });

  it("cuts to maxLength and trims again", () => {
    expect(sepaText("abcde fghij", 6)).toBe("abcde");
    expect(sepaText("x".repeat(100), 70)).toHaveLength(70);
  });
});

describe("xmlText", () => {
  it("equals sepaText, because no escapable character survives", () => {
    expect(xmlText("A & B <i>x</i> 'q'", 70)).toBe("A B i x /i 'q'");
  });
});

describe("sepaId", () => {
  it("accepts 1 to 35 letters and digits", () => {
    expect(sepaId("INV2026x1")).toBe("INV2026x1");
    expect(sepaId("a".repeat(35))).toBe("a".repeat(35));
  });
  it.each(["", "a".repeat(36), "a b", "a/b", "a-b", "ä"])("refuses %j", (v) => {
    expect(() => sepaId(v)).toThrow();
  });
});
