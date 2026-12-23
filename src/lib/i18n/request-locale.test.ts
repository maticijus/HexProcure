import { afterEach, describe, expect, it } from "vitest";
import { currentLocaleName, locales, pickLocale } from "./index";

describe("pickLocale", () => {
  afterEach(() => delete process.env.HEXPROCURE_LOCALE);

  it("takes the cookie value when it is a registered locale", () => {
    process.env.HEXPROCURE_LOCALE = "en";
    expect(pickLocale("pirate")).toBe("pirate");
  });

  it("falls back to HEXPROCURE_LOCALE, then to en", () => {
    expect(pickLocale(undefined)).toBe("en");
    process.env.HEXPROCURE_LOCALE = "pirate";
    expect(pickLocale(undefined)).toBe("pirate");
    expect(pickLocale("xx")).toBe("pirate");
    process.env.HEXPROCURE_LOCALE = "xx";
    expect(pickLocale("yy")).toBe("en");
  });

  it("does not take a name that only the object prototype has", () => {
    for (const name of ["__proto__", "constructor", "toString", "hasOwnProperty"]) {
      expect(pickLocale(name)).toBe("en");
      process.env.HEXPROCURE_LOCALE = name;
      expect(pickLocale(undefined)).toBe("en");
      expect(currentLocaleName()).toBe("en");
      delete process.env.HEXPROCURE_LOCALE;
    }
  });

  it("every registered locale has its own display name", () => {
    const names = Object.values(locales).map((pack) => pack.name);
    expect(names).toContain("English");
    expect(names).toContain("Pirate English");
    expect(new Set(names).size).toBe(names.length);
  });
});
