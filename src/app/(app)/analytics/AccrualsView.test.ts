import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AccrualsView } from "./AccrualsView";

describe("AccrualsView", () => {
  it("shows a message for an invalid asOf instead of today's figures", async () => {
    const html = renderToStaticMarkup(await AccrualsView({ asOf: "2026-02-30" }));
    expect(html).toContain("asOf must be a valid YYYY-MM-DD date");
    expect(html).not.toContain("accrual-total");
  });

  it("labels the group select Group by", async () => {
    const html = renderToStaticMarkup(await AccrualsView({ asOf: "bad" }));
    expect(html).toMatch(/Group by\s*<select/);
  });
});
