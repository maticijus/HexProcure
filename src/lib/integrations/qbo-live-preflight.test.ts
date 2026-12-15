import { describe, expect, it } from "vitest";
import { qboLivePreflight } from "./qbo-live-preflight";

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
