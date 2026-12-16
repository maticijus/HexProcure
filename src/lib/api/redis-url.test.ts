import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { register } from "@/instrumentation";
import { getRedisUrl } from "./redis-url";

const WARNING =
  "[rate-limit] REDIS_URL is set but TRUST_PROXY is not true: every client shares one rate-limit bucket across all nodes";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("getRedisUrl", () => {
  it("returns null when unset or empty", () => {
    vi.stubEnv("REDIS_URL", undefined);
    expect(getRedisUrl()).toBeNull();
    vi.stubEnv("REDIS_URL", "");
    expect(getRedisUrl()).toBeNull();
  });

  it.each(["redis://h:6379/0", "rediss://u:p@h", "redis://h", "redis://h:6379/"])("accepts %s", (url) => {
    vi.stubEnv("REDIS_URL", url);
    expect(getRedisUrl()).toBe(url);
  });

  it.each([
    "http://h",
    "localhost:6379",
    "redis://",
    "redis://h/x",
    "redis://h/-1",
    "redis://h/1/2",
    "redis://user:hunter2secret@/0",
    "redis://user:hunter2secret@h/abc",
  ])("rejects %s without echoing the value", (url) => {
    vi.stubEnv("REDIS_URL", url);
    let message = "";
    try {
      getRedisUrl();
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toBe("REDIS_URL must be a redis:// or rediss:// URL");
  });
});

describe("instrumentation startup check", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    vi.stubEnv("INTEGRATION_DISPATCH_INTERVAL_MS", undefined);
  });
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
