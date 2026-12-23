import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { attachmentEntityType, contractStatus, contractType, integrationConnectionStatus, invoicePaymentStatus, invoiceStatus, orderCadence, poLineKind, poStatus, quoteStatus, requisitionStatus, rfqStatus, userRole, invoiceKind } from "@/lib/db/schema";
import { currentLang, definePack, enumLabel, hasEnumLabel, locales, t } from "./index";
import { en } from "./en";
import { tRich } from "./rich";

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");

/** Problems a pack would cause: keys English does not have, or placeholders that differ from English. */
function packProblems(messages: Record<string, string | undefined>): string[] {
  return Object.entries(messages).flatMap(([key, value]) => {
    const english = (en as Record<string, string>)[key];
    if (english === undefined) return [`${key}: not an English key`];
    if (value !== undefined && placeholders(value) !== placeholders(english)) return [`${key}: placeholders differ`];
    return [];
  });
}

describe("t", () => {
  beforeEach(() => {
    locales.test = definePack("xx-test", {
      "nav.requisitions": "Reqs (test)",
      "dashboard.welcome": "Ahoy {name}",
    });
  });

  afterEach(() => {
    delete locales.test;
    delete process.env.HEXPROCURE_LOCALE;
  });

  it("returns the English string by default", () => {
    expect(t("nav.requisitions")).toBe(en["nav.requisitions"]);
  });

  it("interpolates {name} placeholders", () => {
    process.env.HEXPROCURE_LOCALE = "test";
    expect(t("dashboard.welcome", { name: "Ada" })).toBe("Ahoy Ada");
  });

  it("requires every placeholder at type level and leaves a missing one visible at runtime", () => {
    // @ts-expect-error vars are required for a key with placeholders
    expect(t("dashboard.welcome")).toBe("Welcome back, {name}");
    // @ts-expect-error wrong placeholder name
    expect(t("dashboard.welcome", { nme: "Ada" })).toBe("Welcome back, {name}");
  });

  it("falls back to English for an unknown locale", () => {
    process.env.HEXPROCURE_LOCALE = "xx";
    expect(t("nav.requisitions")).toBe(en["nav.requisitions"]);
    expect(currentLang()).toBe("en");
  });

  it("falls back to English for a key missing in the active locale", () => {
    process.env.HEXPROCURE_LOCALE = "test";
    expect(t("nav.requisitions")).toBe("Reqs (test)");
    expect(t("nav.dashboard")).toBe(en["nav.dashboard"]);
  });

  it("reports the lang of the active pack", () => {
    process.env.HEXPROCURE_LOCALE = "test";
    expect(currentLang()).toBe("xx-test");
  });

  it("definePack rejects keys that English does not have", () => {
    // @ts-expect-error unknown key
    definePack("en", { "nope.key": "x" });
  });
});

describe("registered locales", () => {
  it("only use English keys and the same {placeholders} as English", () => {
    for (const [name, pack] of Object.entries(locales)) {
      expect(packProblems(pack.messages), name).toEqual([]);
    }
  });

  it("the checker catches a bad pack", () => {
    expect(packProblems({ "nope.key": "x", "dashboard.welcome": "Ahoy" })).toHaveLength(2);
    expect(packProblems({ "dashboard.welcome": "Ahoy {name}" })).toEqual([]);
  });
});

describe("pirate locale", () => {
  it("shows bracketed English only in page H1 keys", () => {
    const h1 = new Set([
      "dashboard.welcome", "purchaseOrders.purchase_orders_2", "approvals.approval_inbox", "analytics.analytics",
      "analytics.spend_analytics", "recurring.recurring_orders", "attachments.attachments", "admin.manage_approval_rules",
      "admin.manage_budgets", "admin.manage_cost_centers", "admin.manage_suppliers", "requisitions.new_requisition",
      "requisitions.requisition_n", "invoices.new_invoice", "suppliers.page_title", "invoices.page_title",
      "requisitions.page_title", "agent_tokens.page_title", "contracts.contracts", "contracts.new_contract_title",
      "contracts.edit_contract_title", "sourcing.title", "sourcing.new_title", "categories.manage", "audit_log.title",
    ]);
    const bracketed = Object.entries(locales.pirate.messages)
      .filter(([k, v]) => !h1.has(k) && /\([A-Z][a-z]+( [A-Za-z]+)*\)|\((email|password|invoice)\)/.test(v ?? ""))
      .map(([k]) => k);
    expect(bracketed).toEqual([]);
  });
});

describe("every registered locale", () => {
  it("is complete: the same keys, the same placeholders, no em dash and no curly apostrophe", () => {
    expect(Object.keys(locales)).toContain("pirate");
    for (const [name, pack] of Object.entries(locales)) {
      expect(Object.keys(pack.messages).sort(), name).toEqual(Object.keys(en).sort());
      expect(packProblems(pack.messages), name).toEqual([]);
      const bad = Object.entries(pack.messages).filter(([, v]) => /[\u2014\u2019]/.test(v ?? ""));
      expect(bad, name).toEqual([]);
    }
  });

  it("has a lang and keeps the pirate tag", () => {
    expect(locales.pirate.lang).toBe("en-x-pirate");
    for (const pack of Object.values(locales)) expect(pack.lang).not.toBe("");
  });
});

describe("enumLabel", () => {
  it("has a catalog entry for every database enum value", () => {
    const groups = [
      ["role", userRole.enumValues],
      ["status", [...requisitionStatus.enumValues, ...poStatus.enumValues, ...invoiceStatus.enumValues, ...invoicePaymentStatus.enumValues, ...rfqStatus.enumValues, ...quoteStatus.enumValues]],
      ["kind", [...poLineKind.enumValues, ...invoiceKind.enumValues]],
      ["cadence", orderCadence.enumValues],
      ["entity", attachmentEntityType.enumValues],
      ["qboStatus", integrationConnectionStatus.enumValues],
      ["decision", ["APPROVE", "REJECT"]],
      ["contractStatus", [...contractStatus.enumValues, "EXPIRING", "EXPIRED"]],
      ["contractType", contractType.enumValues],
      ["matchException", ["UNMATCHED_LINE", "QUANTITY_MISMATCH", "OVER_INVOICED", "OVER_INVOICED_AMOUNT", "SERVICE_NOT_ACCEPTED", "PRICE_MISMATCH"]],
    ] as const;
    for (const [group, values] of groups) {
      for (const value of values) expect(hasEnumLabel(group, value), `${group}.${value}`).toBe(true);
    }
  });

  it("labels the audit actions and shows an unknown action as it is", () => {
    expect(enumLabel("auditAction", "API_TOKEN_CREATED")).toBe("Agent token created");
    expect(enumLabel("auditAction", "SOMETHING_NEW")).toBe("SOMETHING_NEW");
    expect(enumLabel("auditEntity", "purchase_order")).toBe("Purchase order");
    expect(enumLabel("auditEntity", "something_new")).toBe("something_new");
    expect(enumLabel("auditKey", "validUntil")).toBe("Valid until");
    expect(enumLabel("auditKey", "somethingNew")).toBe("somethingNew");
  });

  it("shows an unknown value as it is", () => {
    expect(enumLabel("status", "SOMETHING_NEW")).toBe("SOMETHING_NEW");
  });
});

describe("tRich", () => {
  it("puts a node into a {slot} of one full message", () => {
    const html = renderToStaticMarkup(createElement("p", null, tRich("admin.csv_help", { header: createElement("code", null, "name,email") })));
    expect(html).toBe(`<p>${t("admin.csv_help", { header: "<code>name,email</code>" })}</p>`);
    expect(html).toContain("<code>name,email</code>");
  });
});
