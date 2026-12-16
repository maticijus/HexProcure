import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { createClient } from "@redis/client";
import {
  clientBucket,
  createRedisLimiter,
  emailKey,
  hitKeys,
  type RedisCommandClient,
} from "./redis-limiter";

const WINDOW = 60_000;

function fakeClient(reply: (args: string[]) => unknown = () => [1, 0]) {
  const calls: string[][] = [];
  const client: RedisCommandClient = {
    sendCommand: async (args) => {
      calls.push(args);
      const out = reply(args);
      if (out instanceof Error) throw out;
      return out;
    },
  };
  return { client, calls };
}

describe("clientBucket", () => {
  it("maps an IPv6 address to its /64", () => {
    expect(clientBucket("2001:db8:1:2::1")).toBe("2001:db8:1:2::/64");
    expect(clientBucket("2001:db8:1:2:ffff::9")).toBe("2001:db8:1:2::/64");
    expect(clientBucket("2001:0db8:0001:0002:0000:0000:0000:0001")).toBe("2001:db8:1:2::/64");
    expect(clientBucket("2001:db8:1:3::1")).not.toBe(clientBucket("2001:db8:1:2::1"));
    expect(clientBucket("::1")).toBe("0:0:0:0::/64");
  });
  it("turns an IPv4-mapped address into the IPv4 address", () => {
    expect(clientBucket("::ffff:10.0.0.1")).toBe("10.0.0.1");
    expect(clientBucket("::ffff:a00:1")).toBe("10.0.0.1");
  });
  it("folds the NAT64 prefix 64:ff9b::/96 to the embedded IPv4 address", () => {
    expect(clientBucket("64:ff9b::1.2.3.4")).toBe("1.2.3.4");
    expect(clientBucket("64:ff9b::102:304")).toBe("1.2.3.4");
    expect(clientBucket("64:ff9b::5.6.7.8")).not.toBe(clientBucket("64:ff9b::1.2.3.4"));
  });
  it("expands a dotted tail inside other IPv6 forms", () => {
    expect(clientBucket("2001:db8:1:2::1.2.3.4")).toBe("2001:db8:1:2::/64");
  });
  it("passes IPv4 and direct through", () => {
    expect(clientBucket("10.0.0.1")).toBe("10.0.0.1");
    expect(clientBucket("direct")).toBe("direct");
  });
});

describe("keys", () => {
  it("stay within 64 bytes for a 10 kB path and a 254 character email", () => {
    const keys = hitKeys("auth", "203.0.113.9", "/" + "a".repeat(10_000));
    for (const k of keys) expect(Buffer.byteLength(k)).toBeLessThanOrEqual(64);
    const e = emailKey("203.0.113.9", "x".repeat(254));
    expect(Buffer.byteLength(e)).toBeLessThanOrEqual(64);
  });
  it("are deterministic, prefixed, and carry neither IP nor email", () => {
    const a = hitKeys("api", "203.0.113.9", "/api/v1/requisitions");
    expect(hitKeys("api", "203.0.113.9", "/api/v1/requisitions")).toEqual(a);
    expect(hitKeys("api", "203.0.113.10", "/api/v1/requisitions")[0]).not.toBe(a[0]);
    for (const k of a) expect(k.startsWith("hp:rl:v1:{api:")).toBe(true);
    const e = emailKey("203.0.113.9", "victim@hex.test");
    expect(e.startsWith("hp:rl:v1:{email:")).toBe(true);
    for (const k of [...a, e]) {
      expect(k).not.toContain("203.0.113.9");
      expect(k).not.toContain("victim");
      expect(k).not.toContain("requisitions");
    }
  });
  it("normalise the email like the in-memory guard", () => {
    expect(emailKey("1.1.1.1", "  Victim@Hex.Test ")).toBe(emailKey("1.1.1.1", "victim@hex.test"));
  });
});

describe("createRedisLimiter with a fake client", () => {
  const hit = { guard: "auth" as const, ip: "1.1.1.1", path: "/api/v1/auth", limit: 10, windowMs: WINDOW };

  it("maps [1, 0] to null and [0, s] to a 429 with retry-after", async () => {
    expect(await createRedisLimiter(fakeClient(() => [1, 0]).client).hit(hit)).toBeNull();
    const res = await createRedisLimiter(fakeClient(() => [0, 7]).client).hit(hit);
    expect(res?.status).toBe(429);
    expect(res?.headers.get("retry-after")).toBe("7");
    expect((await res!.json()).error.code).toBe("RATE_LIMITED");
  });

  it("sends EVALSHA with 3 keys and the ARGV order of the spec", async () => {
    const { client, calls } = fakeClient();
    await createRedisLimiter(client).hit(hit);
    const [cmd, , numkeys, ...rest] = calls[0];
    expect(cmd).toBe("EVALSHA");
    expect(numkeys).toBe("3");
    expect(rest.slice(0, 3)).toEqual(hitKeys("auth", "1.1.1.1", "/api/v1/auth"));
    expect(rest.slice(3, 6)).toEqual(["10", String(WINDOW), "64"]);
    expect(rest).toHaveLength(8); // limit, window, cap, path hash, nonce
  });

  it("falls back to EVAL exactly once on NOSCRIPT", async () => {
    let first = true;
    const { client, calls } = fakeClient(([cmd]) => {
      if (cmd === "EVALSHA" && first) {
        first = false;
        return new Error("NOSCRIPT No matching script");
      }
      return [1, 0];
    });
    expect(await createRedisLimiter(client).hit(hit)).toBeNull();
    expect(calls.map((c) => c[0])).toEqual(["EVALSHA", "EVAL"]);
  });

  it("does not retry other errors", async () => {
    const { client, calls } = fakeClient(() => new Error("boom"));
    await expect(createRedisLimiter(client).hit(hit)).rejects.toThrow("boom");
    expect(calls).toHaveLength(1);
  });

  it("uses distinct nonces so two hits in one millisecond both count", async () => {
    const { client, calls } = fakeClient();
    const limiter = createRedisLimiter(client);
    await limiter.hit(hit);
    await limiter.hit(hit);
    expect(calls[0].at(-1)).not.toBe(calls[1].at(-1));
  });

  it("check, fail and clear use the email key", async () => {
    const { client, calls } = fakeClient(([cmd]) => (cmd === "DEL" ? 1 : [1, 0]));
    const limiter = createRedisLimiter(client);
    const key = emailKey("1.1.1.1", "v@hex.test");
    expect(await limiter.check({ ip: "1.1.1.1", email: "v@hex.test", limit: 10, windowMs: WINDOW })).toBeNull();
    await limiter.fail({ ip: "1.1.1.1", email: "v@hex.test", windowMs: WINDOW });
    await limiter.clear({ ip: "1.1.1.1", email: "v@hex.test" });
    expect(calls[0].slice(2, 4)).toEqual(["1", key]);
    expect(calls[1].slice(2, 4)).toEqual(["1", key]);
    expect(calls[2]).toEqual(["DEL", key]);
  });

  it("check maps a denial to 429", async () => {
    const res = await createRedisLimiter(fakeClient(() => [0, 3]).client).check({
      ip: "1.1.1.1",
      email: "v@hex.test",
      limit: 10,
      windowMs: WINDOW,
    });
    expect(res?.status).toBe(429);
  });
});

describe.skipIf(!process.env.TEST_REDIS_URL)("redis scripts against a real Redis", () => {
  const redis = createClient({ url: process.env.TEST_REDIS_URL });
  const raw: RedisCommandClient = { sendCommand: (args) => redis.sendCommand(args) };
  const limiter = createRedisLimiter(raw);
  const touched: string[] = [];
  let ip = "";

  beforeAll(async () => {
    await redis.connect();
  });
  afterAll(async () => {
    if (touched.length) await redis.del(touched);
    await redis.close();
  });
  beforeEach(() => {
    // a fresh client per test, so worktrees sharing one Redis never share keys
    ip = `10.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}`;
  });

  const hitArgs = (path: string, limit: number) => ({ guard: "auth" as const, ip, path, limit, windowMs: WINDOW });
  const track = (keys: string[]) => {
    touched.push(...keys);
    return keys;
  };
  const redisNow = async () => {
    const [s, us] = (await redis.sendCommand(["TIME"])) as string[];
    return Number(s) * 1000 + Math.floor(Number(us) / 1000);
  };

  it("limits, then answers 429", async () => {
    track(hitKeys("auth", ip, "/api/v1/auth/login"));
    for (let i = 0; i < 3; i++) expect(await limiter.hit(hitArgs("/api/v1/auth/login", 3))).toBeNull();
    const res = await limiter.hit(hitArgs("/api/v1/auth/login", 3));
    expect(res?.status).toBe(429);
    expect(Number(res?.headers.get("retry-after"))).toBeGreaterThanOrEqual(59);
  });

  it("prunes expired entries", async () => {
    const [key] = track(hitKeys("auth", ip, "/api/v1/auth/login"));
    const old = (await redisNow()) - WINDOW - 1;
    for (let i = 0; i < 3; i++) await redis.zAdd(key, { score: old, value: `${old}:seed${i}` });
    expect(await limiter.hit(hitArgs("/api/v1/auth/login", 3))).toBeNull();
    expect(await redis.zCard(key)).toBe(1);
  });

  it("derives retry-after from the oldest entry", async () => {
    const [key] = track(hitKeys("auth", ip, "/api/v1/auth/login"));
    const seed = (await redisNow()) - WINDOW + 2500;
    await redis.zAdd(key, { score: seed, value: `${seed}:seed` });
    const res = await limiter.hit(hitArgs("/api/v1/auth/login", 1));
    expect(res?.headers.get("retry-after")).toBe("3");
  });

  it("sets a TTL of at most the window", async () => {
    const [key] = track(hitKeys("auth", ip, "/api/v1/auth/login"));
    await limiter.hit(hitArgs("/api/v1/auth/login", 3));
    const ttl = await redis.pTTL(key);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(WINDOW);
  });

  it("counts five calls of the real hit script in one MULTI", async () => {
    const keys = track(hitKeys("auth", ip, "/api/v1/auth/login"));
    const evals: string[][] = [];
    const recorder: RedisCommandClient = {
      sendCommand: async (args) => {
        if (args[0] === "EVALSHA") throw new Error("NOSCRIPT recorder");
        evals.push(args);
        return [1, 0];
      },
    };
    for (let i = 0; i < 5; i++) await createRedisLimiter(recorder).hit(hitArgs("/api/v1/auth/login", 10));
    const multi = redis.multi();
    for (const args of evals) multi.sendCommand(args);
    await multi.exec();
    expect(await redis.zCard(keys[0])).toBe(5);
  });

  it("sends the 65th new path to the shared overflow log", async () => {
    const [, idx, of] = track(hitKeys("auth", ip, "/api/v1/p0"));
    for (let i = 0; i < 64; i++) {
      const path = `/api/v1/p${i}`;
      track(hitKeys("auth", ip, path));
      expect(await limiter.hit(hitArgs(path, 2))).toBeNull();
    }
    expect(await redis.zCard(idx)).toBe(64);
    expect(await limiter.hit(hitArgs("/api/v1/new1", 2))).toBeNull();
    expect(await limiter.hit(hitArgs("/api/v1/new2", 2))).toBeNull();
    expect(await redis.zCard(of)).toBe(2);
    expect((await limiter.hit(hitArgs("/api/v1/new3", 2)))?.status).toBe(429); // overflow paths share one budget
    expect(await limiter.hit(hitArgs("/api/v1/p0", 2))).toBeNull(); // an indexed path keeps its own key
    expect(await redis.zCard(hitKeys("auth", ip, "/api/v1/p0")[0])).toBe(2);
  });

  it("counts failed logins, clears them, and isolates clients", async () => {
    const other = ip + "9"; // never a valid client in this test run
    track([emailKey(ip, "v@hex.test"), emailKey(other, "v@hex.test")]);
    const q = { ip, email: "v@hex.test", limit: 3, windowMs: WINDOW };
    for (let i = 0; i < 3; i++) {
      expect(await limiter.check(q)).toBeNull();
      await limiter.fail(q);
    }
    expect((await limiter.check(q))?.status).toBe(429);
    expect(await limiter.check({ ...q, ip: other })).toBeNull();
    await limiter.clear(q);
    expect(await limiter.check(q)).toBeNull();
  });

  it("check on a missing key creates nothing", async () => {
    const key = emailKey(ip, "ghost@hex.test");
    await limiter.check({ ip, email: "ghost@hex.test", limit: 3, windowMs: WINDOW });
    expect(await redis.exists(key)).toBe(0);
  });
});
