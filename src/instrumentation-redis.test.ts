import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { register } from "./instrumentation";

const WARNING =
  "[rate-limit] REDIS_URL is set but TRUST_PROXY is not true: every client shares one rate-limit bucket across all nodes";

beforeEach(() => {
  vi.stubEnv("NEXT_RUNTIME", "nodejs");
  vi.stubEnv("INTEGRATION_DISPATCH_INTERVAL_MS", undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("instrumentation rate-limit startup check", () => {
  it("warns once when REDIS_URL is set and TRUST_PROXY is not true", async () => {
    vi.stubEnv("REDIS_URL", "redis://h:6379/0");
    vi.stubEnv("TRUST_PROXY", "");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await register();
    expect(warn.mock.calls.filter(([m]) => m === WARNING)).toHaveLength(1);
  });

  it("stays quiet with TRUST_PROXY=true or without REDIS_URL", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("REDIS_URL", "redis://h:6379/0");
    vi.stubEnv("TRUST_PROXY", "true");
    await register();
    vi.stubEnv("REDIS_URL", "");
    vi.stubEnv("TRUST_PROXY", "");
    await register();
    expect(warn).not.toHaveBeenCalled();
  });

  it("stops startup on a malformed REDIS_URL", async () => {
    vi.stubEnv("REDIS_URL", "http://nope");
    await expect(register()).rejects.toThrow("REDIS_URL must be a redis:// or rediss:// URL");
  });
});
