import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DemoLogins, DemoRoot } from "./Demo";

const html = (demo: boolean) => renderToStaticMarkup(createElement(DemoRoot, { demo, children: createElement(DemoLogins) }));

describe("demo logins", () => {
  it("say that input is shared, only with the switch", () => {
    expect(html(true)).toContain("Everyone sees what you enter. Do not use real data.");
    expect(html(false)).toBe("");
  });
});
