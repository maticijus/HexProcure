import { describe, expect, it } from "vitest";
import { fileState, mayCancel, mayMarkSent, mayRelease } from "./payment-file";

const t = new Date("2026-12-01T10:00:00Z");
const live = { cancelledAt: null, sentAt: null };
const sent = { cancelledAt: null, sentAt: t };
const cancelled = { cancelledAt: t, sentAt: null };
const item = { releasedAt: null };
const scheduled = { paymentStatus: "SCHEDULED" };

describe("fileState", () => {
  it("gives CANCELLED, SENT or LIVE", () => {
    expect(fileState(live)).toBe("LIVE");
    expect(fileState(sent)).toBe("SENT");
    expect(fileState(cancelled)).toBe("CANCELLED");
  });
});

describe("mayCancel and mayMarkSent", () => {
  it.each([
    ["FINANCE", live, true],
    ["ADMIN", live, true],
    ["FINANCE", sent, false],
    ["FINANCE", cancelled, false],
    ["MANAGER", live, false],
    ["REQUESTER", live, false],
  ] as const)("%s on a %j file: %s", (role, file, ok) => {
    expect(mayCancel(file, role)).toBe(ok);
    expect(mayMarkSent(file, role)).toBe(ok);
  });
});

describe("mayRelease", () => {
  it.each([
    ["FINANCE", sent, item, scheduled, true],
    ["ADMIN", sent, item, scheduled, true],
    ["FINANCE", live, item, scheduled, false],
    ["FINANCE", cancelled, item, scheduled, false],
    ["FINANCE", sent, { releasedAt: t }, scheduled, false],
    ["FINANCE", sent, item, { paymentStatus: "PAID" }, false],
    ["FINANCE", sent, item, { paymentStatus: "UNPAID" }, false],
    ["MANAGER", sent, item, scheduled, false],
    ["REQUESTER", sent, item, scheduled, false],
  ] as const)("%s, %j file, %j item, %j invoice: %s", (role, file, it_, inv, ok) => {
    expect(mayRelease(file, it_, inv, role)).toBe(ok);
  });
});
