import { describe, it, expect } from "vitest";
import { loadConfig } from "./config.js";

describe("loadConfig", () => {
  it("reads the env, strips trailing slashes and defaults the timeout", () => {
    expect(loadConfig({ HEXPROCURE_URL: "https://hex.example.com//", HEXPROCURE_TOKEN: "hxp_x" })).toEqual({
      baseUrl: "https://hex.example.com",
      token: "hxp_x",
      timeoutMs: 10_000,
    });
    expect(loadConfig({ HEXPROCURE_URL: "http://localhost:3000", HEXPROCURE_TOKEN: "hxp_x", HEXPROCURE_TIMEOUT_MS: "2500" }).timeoutMs).toBe(2500);
  });

  it("names every missing variable and never echoes the token", () => {
    expect(() => loadConfig({})).toThrow(/HEXPROCURE_URL, HEXPROCURE_TOKEN/);
    expect(() => loadConfig({ HEXPROCURE_URL: "https://h.test" })).toThrow(/HEXPROCURE_TOKEN/);
    expect(() => loadConfig({ HEXPROCURE_TOKEN: "hxp_secret" })).not.toThrow(/hxp_secret/);
  });

  it("rejects a bad url, scheme or timeout", () => {
    const base = { HEXPROCURE_TOKEN: "hxp_x" };
    expect(() => loadConfig({ ...base, HEXPROCURE_URL: "nope" })).toThrow(/valid URL/);
    expect(() => loadConfig({ ...base, HEXPROCURE_URL: "ftp://h.test" })).toThrow(/http/);
    expect(() => loadConfig({ ...base, HEXPROCURE_URL: "https://h.test", HEXPROCURE_TIMEOUT_MS: "0" })).toThrow(/TIMEOUT/);
    expect(() => loadConfig({ ...base, HEXPROCURE_URL: "https://h.test", HEXPROCURE_TIMEOUT_MS: "abc" })).toThrow(/TIMEOUT/);
  });

  it("rejects a query string, a fragment and an oversized timeout", () => {
    const base = { HEXPROCURE_TOKEN: "hxp_x" };
    expect(() => loadConfig({ ...base, HEXPROCURE_URL: "https://erp.example/app?tenant=acme" })).toThrow(/query string/);
    expect(() => loadConfig({ ...base, HEXPROCURE_URL: "https://erp.example/app#x" })).toThrow(/fragment/);
    expect(() => loadConfig({ ...base, HEXPROCURE_URL: "https://erp.example", HEXPROCURE_TIMEOUT_MS: "3000000000" })).toThrow(/1 to 60000/);
    expect(loadConfig({ ...base, HEXPROCURE_URL: "https://erp.example/app/" }).baseUrl).toBe("https://erp.example/app");
  });

  it("requires https except for localhost and 127.0.0.1, unless explicitly overridden", () => {
    const base = { HEXPROCURE_TOKEN: "hxp_x" };
    expect(() => loadConfig({ ...base, HEXPROCURE_URL: "http://erp.example.com" })).toThrow(/https.*HEXPROCURE_ALLOW_INSECURE/s);
    expect(() => loadConfig({ ...base, HEXPROCURE_URL: "http://10.0.0.5:3000" })).toThrow(/https/);
    expect(loadConfig({ ...base, HEXPROCURE_URL: "http://localhost:3000" }).baseUrl).toBe("http://localhost:3000");
    expect(loadConfig({ ...base, HEXPROCURE_URL: "http://127.0.0.1:3000" }).baseUrl).toBe("http://127.0.0.1:3000");
    expect(loadConfig({ ...base, HEXPROCURE_URL: "http://erp.example.com", HEXPROCURE_ALLOW_INSECURE: "1" }).baseUrl).toBe("http://erp.example.com");
    expect(() => loadConfig({ ...base, HEXPROCURE_URL: "http://erp.example.com", HEXPROCURE_ALLOW_INSECURE: "yes" })).toThrow(/https/);
  });
});
