import { describe, expect, it } from "vitest";
import { barWidthPercent } from "./bar-width";

describe("barWidthPercent", () => {
  it("a bar never gets a negative width", () => {
    expect(barWidthPercent(-2500, 10_000)).toBe(0);
    expect(barWidthPercent(0, 10_000)).toBe(0);
    expect(barWidthPercent(2500, 10_000)).toBe(25);
    expect(barWidthPercent(20_000, 10_000)).toBe(100);
  });
});
