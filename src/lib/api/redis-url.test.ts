import { describe, it, expect, afterEach, vi } from "vitest";
import { getRedisUrl } from "./redis-url";

afterEach(() => vi.unstubAllEnvs());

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
