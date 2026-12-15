import { describe, expect, it } from "vitest";
import { appTimeZone, todayIso } from "./timezone";

describe("appTimeZone", () => {
  it("defaults to UTC and accepts IANA names", () => {
    expect(appTimeZone({})).toBe("UTC");
    expect(appTimeZone({ HEXPROCURE_TIMEZONE: "" })).toBe("UTC");
    expect(appTimeZone({ HEXPROCURE_TIMEZONE: "Europe/Prague" })).toBe("Europe/Prague");
  });

  it("refuses a name that is not a time zone, so a typo stops the app at startup", () => {
    expect(() => appTimeZone({ HEXPROCURE_TIMEZONE: "Mars/Olympus" })).toThrow(/HEXPROCURE_TIMEZONE/);
  });
});

describe("todayIso", () => {
  const prague = "Europe/Prague";

  it("rolls over at local midnight in summer time (UTC+2)", () => {
    expect(todayIso(new Date("2026-06-14T21:59:59Z"), prague)).toBe("2026-06-14");
    expect(todayIso(new Date("2026-06-14T22:00:00Z"), prague)).toBe("2026-06-15");
  });

  it("rolls over at local midnight in winter time (UTC+1)", () => {
    expect(todayIso(new Date("2026-12-14T22:59:59Z"), prague)).toBe("2026-12-14");
    expect(todayIso(new Date("2026-12-14T23:00:00Z"), prague)).toBe("2026-12-15");
  });

  it("handles the leap day and year end", () => {
    expect(todayIso(new Date("2028-02-28T23:30:00Z"), prague)).toBe("2028-02-29");
    expect(todayIso(new Date("2026-12-31T23:30:00Z"), prague)).toBe("2027-01-01");
  });

  it("uses UTC when no zone is configured", () => {
    expect(todayIso(new Date("2026-06-14T22:30:00Z"), "UTC")).toBe("2026-06-14");
  });
});
