import { describe, expect, it } from "vitest";
import { en } from "./en";
import { invoices as pirate } from "./locales/pirate/invoices";

describe("the warnings that name an amount", () => {
  it.each(["ALLOWANCE_LEFT_OUT", "CHARGE_LEFT_OUT", "LINES_DO_NOT_ADD_UP"])("%s uses {value} in both catalogs", (code) => {
    const key = `invoices.einvoice_warning_${code}`;
    expect((en as Record<string, string>)[key]).toContain("{value}");
    expect((pirate as Record<string, string>)[key]).toContain("{value}");
  });
});
