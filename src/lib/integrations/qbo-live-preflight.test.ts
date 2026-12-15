import { describe, expect, it } from "vitest";
import {
  isQboLiveRequired,
  isTestDatabaseUrl,
  qboLivePreflight,
} from "./qbo-live-preflight";

const FULL = {
  QBO_CLIENT_ID: "a",
  QBO_CLIENT_SECRET: "b",
  QBO_LIVE_REALM_ID: "c",
  QBO_LIVE_REFRESH_TOKEN: "d",
  INTEGRATION_ENC_KEY: "e",
};

describe("qboLivePreflight", () => {
  it("runs when every name is set", () => {
    expect(qboLivePreflight(FULL)).toEqual({
      run: true,
      missing: [],
      message: "",
    });
  });

  it("lists missing names in contract order and formats the skip message", () => {
    const r = qboLivePreflight({
      QBO_LIVE_REFRESH_TOKEN: "d",
      QBO_CLIENT_ID: "a",
    });
    expect(r.run).toBe(false);
    expect(r.missing).toEqual([
      "QBO_CLIENT_SECRET",
      "QBO_LIVE_REALM_ID",
      "INTEGRATION_ENC_KEY",
    ]);
    expect(r.message).toBe(
      "QBO live smoke SKIPPED: missing env QBO_CLIENT_SECRET, QBO_LIVE_REALM_ID, INTEGRATION_ENC_KEY",
    );
  });

  it("treats empty strings as missing", () => {
    const r = qboLivePreflight({ ...FULL, QBO_CLIENT_ID: "" });
    expect(r.missing).toEqual(["QBO_CLIENT_ID"]);
  });
});

describe("isTestDatabaseUrl", () => {
  it("accepts hexprocure_test names only", () => {
    expect(
      isTestDatabaseUrl("postgresql://u:p@127.0.0.1:5432/hexprocure_test"),
    ).toBe(true);
    expect(
      isTestDatabaseUrl(
        "postgresql://u:p@127.0.0.1:5432/hexprocure_test_hpnl_t3?sslmode=disable",
      ),
    ).toBe(true);
    expect(
      isTestDatabaseUrl("postgresql://u:p@127.0.0.1:5432/hexprocure_dev"),
    ).toBe(false);
    expect(isTestDatabaseUrl("postgresql://u:p@127.0.0.1:5432/")).toBe(false);
    expect(isTestDatabaseUrl(undefined)).toBe(false);
    expect(isTestDatabaseUrl("not a url")).toBe(false);
  });
});

describe("isQboLiveRequired", () => {
  it("accepts 1 and true, rejects unset and 0", () => {
    expect(isQboLiveRequired("1")).toBe(true);
    expect(isQboLiveRequired("true")).toBe(true);
    expect(isQboLiveRequired("TRUE")).toBe(true);
    expect(isQboLiveRequired(undefined)).toBe(false);
    expect(isQboLiveRequired("0")).toBe(false);
    expect(isQboLiveRequired("")).toBe(false);
  });
});
