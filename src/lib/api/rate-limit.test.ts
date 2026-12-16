import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createClient } from "@redis/client";
import { resetRateLimits } from "./request-guards";
import {
  clearLoginFailuresShared,
  createRateLimiter,
  defaultCreateClient,
  loginRateLimit,
  rateLimit,
  recordLoginFailureShared,
  type LimiterClient,
} from "./rate-limit";

const URL_WITH_SECRET = "redis://user:hunter2secret@redis.internal:6379/3";
const OPTS = { deadlineMs: 100, connectMs: 1000, openMs: 30_000 };

const req = (ip = "9.9.9.9", path = "/api/v1/auth/login") =>
  new Request(`https://procure.example.com${path}`, {
    method: "POST",
    headers: { "x-forwarded-for": ip },
  });

interface Fake extends LimiterClient {
  calls: string[][];
  connects: number;
  mode: "ok" | "fail" | "hang" | "deny";
  connectDelay: number;
}

function makeFake(): Fake {
  const fake: Fake = {
    calls: [],
    connects: 0,
    mode: "ok",
    connectDelay: 0,
    on: () => fake,
    destroy: () => {},
    connect: () => {
      fake.connects++;
      if (fake.connectDelay < 0) return new Promise<void>(() => {});
      if (fake.connectDelay === 0) return Promise.resolve();
      return new Promise<void>((resolve) => setTimeout(resolve, fake.connectDelay));
    },
    sendCommand: async (args: string[]) => {
      fake.calls.push(args);
      if (fake.mode === "fail") throw Object.assign(new Error(`connect to ${URL_WITH_SECRET} failed`), { code: "ECONNRESET" });
      if (fake.mode === "hang") return new Promise<unknown>(() => {});
      if (args[0] === "DEL") return 1;
      if (fake.mode === "deny") return [0, 7];
      return [1, 0];
    },
  };
  return fake;
}

let warn: ReturnType<typeof vi.spyOn>;
let info: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.stubEnv("TRUST_PROXY", "true");
  vi.stubEnv("REDIS_URL", "");
  resetRateLimits();
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  info = vi.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const logged = () => [...warn.mock.calls, ...info.mock.calls].map((c) => String(c[0]));

describe("facade without REDIS_URL", () => {
  it("answers like the in-memory guards and opens no client", async () => {
    const create = vi.fn(makeFake);
    const rl = createRateLimiter({ redisUrl: null, createClient: create });
    expect(await rl.rateLimit(req(), 2, 60_000, "auth")).toBeNull();
    expect(await rl.rateLimit(req(), 2, 60_000, "auth")).toBeNull();
    expect((await rl.rateLimit(req(), 2, 60_000, "auth"))?.status).toBe(429);
    expect(create).not.toHaveBeenCalled();
  });

  it("the default exports read REDIS_URL lazily and stay in memory when unset", async () => {
    expect(await rateLimit(req("8.8.8.8"), 1, 60_000, "api")).toBeNull();
    expect((await rateLimit(req("8.8.8.8"), 1, 60_000, "api"))?.status).toBe(429);
    await recordLoginFailureShared(req(), "v@hex.test", 60_000);
    expect((await loginRateLimit(req(), "v@hex.test", 1, 60_000))?.status).toBe(429);
    await clearLoginFailuresShared(req(), "v@hex.test");
    expect(await loginRateLimit(req(), "v@hex.test", 1, 60_000)).toBeNull();
  });
});

describe("circuit", () => {
  it("serves the in-memory decision on failure, logs once and never leaks the URL", async () => {
    vi.useFakeTimers();
    const fake = makeFake();
    fake.mode = "fail";
    const rl = createRateLimiter({ ...OPTS, redisUrl: URL_WITH_SECRET, createClient: () => fake });
    expect(await rl.rateLimit(req(), 1, 60_000, "auth")).toBeNull();
    const callsAfterFirst = fake.calls.length;
    expect((await rl.rateLimit(req(), 1, 60_000, "auth"))?.status).toBe(429); // memory decision
    expect(fake.calls.length).toBe(callsAfterFirst); // open circuit: no Redis call
    const lines = logged();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toBe("[rate-limit] redis unavailable (ECONNRESET), in-memory limits on this node for 30s");
    for (const l of lines) {
      expect(l).not.toContain("redis://");
      expect(l).not.toContain("hunter2secret");
    }
  });

  it("tries Redis again after the open period and logs recovery", async () => {
    vi.useFakeTimers();
    const fake = makeFake();
    fake.mode = "fail";
    const rl = createRateLimiter({ ...OPTS, redisUrl: URL_WITH_SECRET, createClient: () => fake });
    await rl.rateLimit(req(), 5, 60_000, "auth");
    fake.mode = "ok";
    await vi.advanceTimersByTimeAsync(30_001);
    const before = fake.calls.length;
    expect(await rl.rateLimit(req(), 5, 60_000, "auth")).toBeNull();
    expect(fake.calls.length).toBeGreaterThan(before);
    expect(logged()).toEqual([
      "[rate-limit] redis unavailable (ECONNRESET), in-memory limits on this node for 30s",
      "[rate-limit] redis recovered",
    ]);
  });

  it("a failed half-open attempt reopens the circuit without a second log line", async () => {
    vi.useFakeTimers();
    const fake = makeFake();
    fake.mode = "fail";
    const rl = createRateLimiter({ ...OPTS, redisUrl: URL_WITH_SECRET, createClient: () => fake });
    await rl.rateLimit(req(), 5, 60_000, "auth");
    await vi.advanceTimersByTimeAsync(30_001);
    await rl.rateLimit(req(), 5, 60_000, "auth");
    expect(logged()).toHaveLength(1);
    const n = fake.calls.length;
    await rl.rateLimit(req(), 5, 60_000, "auth");
    expect(fake.calls.length).toBe(n);
  });

  it("treats a command that never settles as a failure after the deadline", async () => {
    vi.useFakeTimers();
    const fake = makeFake();
    fake.mode = "hang";
    const rl = createRateLimiter({ ...OPTS, redisUrl: URL_WITH_SECRET, createClient: () => fake });
    const p = rl.rateLimit(req(), 5, 60_000, "auth");
    let settled = false;
    void p.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(99);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    expect(await p).toBeNull();
    expect(logged()[0]).toMatch(/^\[rate-limit\] redis unavailable \(timeout lag=\d+\)/);
  });

  it("awaits a slow connect without a failure or a log line", async () => {
    vi.useFakeTimers();
    const fake = makeFake();
    fake.connectDelay = 50;
    fake.mode = "deny";
    const rl = createRateLimiter({ ...OPTS, redisUrl: URL_WITH_SECRET, createClient: () => fake });
    const p = rl.rateLimit(req(), 5, 60_000, "auth");
    await vi.advanceTimersByTimeAsync(60);
    expect((await p)?.status).toBe(429); // the Redis decision (reply [0, 7])
    expect(logged()).toHaveLength(0);
    expect(fake.connects).toBe(1);
  });

  it("shares one pending connect between concurrent calls", async () => {
    vi.useFakeTimers();
    const fake = makeFake();
    fake.connectDelay = 50;
    const rl = createRateLimiter({ ...OPTS, redisUrl: URL_WITH_SECRET, createClient: () => fake });
    const ps = [rl.rateLimit(req(), 5, 60_000, "auth"), rl.rateLimit(req("7.7.7.7"), 5, 60_000, "auth")];
    await vi.advanceTimersByTimeAsync(60);
    await Promise.all(ps);
    expect(fake.connects).toBe(1);
  });

  it("opens the circuit when connect never settles within the budget", async () => {
    vi.useFakeTimers();
    const fake = makeFake();
    fake.connectDelay = -1;
    const rl = createRateLimiter({ ...OPTS, redisUrl: URL_WITH_SECRET, createClient: () => fake });
    const p = rl.rateLimit(req(), 5, 60_000, "auth");
    await vi.advanceTimersByTimeAsync(1001);
    expect(await p).toBeNull();
    expect(logged()).toHaveLength(1);
    expect(fake.calls).toHaveLength(0);
  });

  it("an error event from the client opens the circuit once", async () => {
    vi.useFakeTimers();
    const fake = makeFake();
    let onError: (e: unknown) => void = () => {};
    fake.on = (event, cb) => {
      if (event === "error") onError = cb;
      return fake;
    };
    const rl = createRateLimiter({ ...OPTS, redisUrl: URL_WITH_SECRET, createClient: () => fake });
    await rl.rateLimit(req(), 5, 60_000, "auth");
    onError(Object.assign(new Error("x"), { code: "ECONNRESET" }));
    onError(Object.assign(new Error("x"), { code: "ECONNRESET" }));
    expect(logged()).toHaveLength(1);
    const n = fake.calls.length;
    await rl.rateLimit(req(), 5, 60_000, "auth");
    expect(fake.calls.length).toBe(n);
  });
});

describe("in-memory fallback with Redis configured", () => {
  const v6 = (n: number) => `2001:db8:1:2::${n}`;

  it("keys IPv6 by the same /64 bucket as the Redis keys, so an outage does not widen the budget", async () => {
    vi.useFakeTimers();
    const fake = makeFake();
    fake.mode = "fail";
    const rl = createRateLimiter({ ...OPTS, redisUrl: URL_WITH_SECRET, createClient: () => fake });
    expect(await rl.rateLimit(req(v6(1)), 1, 60_000, "auth")).toBeNull();
    expect((await rl.rateLimit(req(v6(2)), 1, 60_000, "auth"))?.status).toBe(429);
    expect(await rl.rateLimit(req("2001:db8:1:3::1"), 1, 60_000, "auth")).toBeNull(); // another /64
    expect(await rl.rateLimit(req("10.0.0.1"), 1, 60_000, "auth")).toBeNull(); // IPv4 unchanged
    expect(await rl.rateLimit(req("10.0.0.2"), 1, 60_000, "auth")).toBeNull();
  });

  it("buckets the login failure pair the same way, and clear removes it", async () => {
    vi.useFakeTimers();
    const fake = makeFake();
    fake.mode = "fail";
    const rl = createRateLimiter({ ...OPTS, redisUrl: URL_WITH_SECRET, createClient: () => fake });
    await rl.recordLoginFailureShared(req(v6(1)), "v@hex.test", 60_000);
    expect((await rl.loginRateLimit(req(v6(2)), "v@hex.test", 1, 60_000))?.status).toBe(429);
    await rl.clearLoginFailuresShared(req(v6(3)), "v@hex.test");
    expect(await rl.loginRateLimit(req(v6(2)), "v@hex.test", 1, 60_000)).toBeNull();
  });

  it("keeps per-address keys when REDIS_URL is unset (unchanged behaviour)", async () => {
    const rl = createRateLimiter({ redisUrl: null });
    expect(await rl.rateLimit(req(v6(1)), 1, 60_000, "auth")).toBeNull();
    expect(await rl.rateLimit(req(v6(2)), 1, 60_000, "auth")).toBeNull();
  });
});

describe("circuit details", () => {
  it("half-open lets one probe through; other calls fall back at once", async () => {
    vi.useFakeTimers();
    const fake = makeFake();
    fake.mode = "fail";
    const rl = createRateLimiter({ ...OPTS, redisUrl: URL_WITH_SECRET, createClient: () => fake });
    await rl.rateLimit(req(), 5, 60_000, "auth");
    await vi.advanceTimersByTimeAsync(30_001);
    fake.mode = "hang";
    const before = fake.calls.length;
    const probe = rl.rateLimit(req("1.1.1.1"), 5, 60_000, "auth");
    await vi.advanceTimersByTimeAsync(0);
    let otherDone = false;
    const other = rl.rateLimit(req("2.2.2.2"), 5, 60_000, "auth").then((r) => ((otherDone = true), r));
    await vi.advanceTimersByTimeAsync(0);
    expect(otherDone).toBe(true); // answered from memory without waiting for the probe
    expect(await other).toBeNull();
    expect(fake.calls.length - before).toBe(1);
    await vi.advanceTimersByTimeAsync(101);
    await probe;
  });

  it("a successful probe closes the circuit at once", async () => {
    vi.useFakeTimers();
    const fake = makeFake();
    fake.mode = "fail";
    const rl = createRateLimiter({ ...OPTS, redisUrl: URL_WITH_SECRET, createClient: () => fake });
    await rl.rateLimit(req(), 5, 60_000, "auth");
    await vi.advanceTimersByTimeAsync(30_001);
    fake.mode = "ok";
    await rl.rateLimit(req(), 5, 60_000, "auth");
    const n = fake.calls.length;
    await rl.rateLimit(req(), 5, 60_000, "auth");
    await rl.rateLimit(req(), 5, 60_000, "auth");
    expect(fake.calls.length - n).toBe(2);
  });

  it("does not log recovered while the circuit is open again", async () => {
    vi.useFakeTimers();
    const fake = makeFake();
    let release: (v: unknown) => void = () => {};
    let n = 0;
    fake.sendCommand = async () => {
      n++;
      if (n === 1) return new Promise((resolve) => (release = resolve));
      throw Object.assign(new Error("x"), { code: "ECONNRESET" });
    };
    const rl = createRateLimiter({ ...OPTS, redisUrl: URL_WITH_SECRET, createClient: () => fake });
    const slow = rl.rateLimit(req("1.1.1.1"), 5, 60_000, "auth");
    await vi.advanceTimersByTimeAsync(0);
    await rl.rateLimit(req("2.2.2.2"), 5, 60_000, "auth"); // trips
    release([1, 0]);
    await slow;
    expect(logged()).toEqual(["[rate-limit] redis unavailable (ECONNRESET), in-memory limits on this node for 30s"]);
  });

  it("swallows a command that rejects after the deadline and logs no host or port", async () => {
    vi.useFakeTimers();
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const fake = makeFake();
      fake.sendCommand = () =>
        new Promise((_, reject) => setTimeout(() => reject(new Error("connect ECONNREFUSED 10.9.8.7:6379")), 150));
      const rl = createRateLimiter({ ...OPTS, redisUrl: URL_WITH_SECRET, createClient: () => fake });
      const p = rl.rateLimit(req(), 5, 60_000, "auth");
      await vi.advanceTimersByTimeAsync(101);
      await p;
      await vi.advanceTimersByTimeAsync(100);
      await vi.advanceTimersByTimeAsync(0);
      expect(unhandled).not.toHaveBeenCalled();
      for (const l of logged()) {
        expect(l).not.toContain("6379");
        expect(l).not.toContain("10.9.8.7");
      }
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  it("ignores an error event from a client that is no longer current", async () => {
    vi.useFakeTimers();
    const first = makeFake();
    first.connectDelay = -1;
    const second = makeFake();
    second.connectDelay = 500;
    const destroyed = vi.fn();
    second.destroy = destroyed;
    let oldHandler: (e: unknown) => void = () => {};
    first.on = (_event, cb) => {
      oldHandler = cb;
      return first;
    };
    const fakes = [first, second];
    const rl = createRateLimiter({ ...OPTS, redisUrl: URL_WITH_SECRET, createClient: () => fakes.shift()! });
    const p1 = rl.rateLimit(req(), 5, 60_000, "auth");
    await vi.advanceTimersByTimeAsync(1001);
    await p1; // connect timeout: first client dropped
    await vi.advanceTimersByTimeAsync(30_001);
    const p2 = rl.rateLimit(req(), 5, 60_000, "auth"); // second client connecting
    await vi.advanceTimersByTimeAsync(10);
    oldHandler(Object.assign(new Error("late"), { code: "ECONNRESET" }));
    expect(destroyed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(600);
    await p2;
  });

  it("logs a stable Redis reply code or a generic code, never the message", async () => {
    vi.useFakeTimers();
    const fake = makeFake();
    fake.sendCommand = async () => {
      throw new Error("WRONGPASS invalid username-password pair for user 'svc'");
    };
    const a = createRateLimiter({ ...OPTS, redisUrl: URL_WITH_SECRET, createClient: () => fake });
    await a.rateLimit(req(), 5, 60_000, "auth");
    fake.sendCommand = async () => {
      throw new Error("boom redis.internal:6379");
    };
    const b = createRateLimiter({ ...OPTS, redisUrl: URL_WITH_SECRET, createClient: () => fake });
    await b.rateLimit(req(), 5, 60_000, "auth");
    const lines = logged();
    expect(lines[0]).toBe("[rate-limit] redis unavailable (WRONGPASS), in-memory limits on this node for 30s");
    expect(lines[1]).toBe("[rate-limit] redis unavailable (error), in-memory limits on this node for 30s");
  });
});

describe("login failure guard", () => {
  it("checks, records and clears on Redis, and clear also wipes the memory pair", async () => {
    const fake = makeFake();
    const rl = createRateLimiter({ ...OPTS, redisUrl: URL_WITH_SECRET, createClient: () => fake });
    // a failure recorded in memory during an earlier outage
    const { recordLoginFailure, checkLoginRateLimit } = await import("./request-guards");
    recordLoginFailure(req(), "v@hex.test", 60_000);
    expect(checkLoginRateLimit(req(), "v@hex.test", 1)?.status).toBe(429);

    expect(await rl.loginRateLimit(req(), "v@hex.test", 10, 60_000)).toBeNull();
    await rl.recordLoginFailureShared(req(), "v@hex.test", 60_000);
    await rl.clearLoginFailuresShared(req(), "v@hex.test");
    expect(fake.calls.map((c) => c[0])).toEqual(["EVALSHA", "EVALSHA", "DEL"]);
    expect(checkLoginRateLimit(req(), "v@hex.test", 1)).toBeNull();
  });

  it("falls back to memory for every operation when Redis fails", async () => {
    vi.useFakeTimers();
    const fake = makeFake();
    fake.mode = "fail";
    const rl = createRateLimiter({ ...OPTS, redisUrl: URL_WITH_SECRET, createClient: () => fake });
    await rl.recordLoginFailureShared(req(), "v@hex.test", 60_000);
    expect((await rl.loginRateLimit(req(), "v@hex.test", 1, 60_000))?.status).toBe(429);
    await rl.clearLoginFailuresShared(req(), "v@hex.test");
    expect(await rl.loginRateLimit(req(), "v@hex.test", 1, 60_000)).toBeNull();
  });
});

describe.skipIf(!process.env.TEST_REDIS_URL)("facade against a real Redis", () => {
  const url = process.env.TEST_REDIS_URL as string;
  const freshIp = () => `10.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}`;

  it("two limiter instances share one budget", async () => {
    const a = createRateLimiter({ ...OPTS, redisUrl: url });
    const b = createRateLimiter({ ...OPTS, redisUrl: url });
    const ip = freshIp();
    for (let i = 0; i < 5; i++) {
      expect(await a.rateLimit(req(ip), 10, 60_000, "auth")).toBeNull();
      expect(await b.rateLimit(req(ip), 10, 60_000, "auth")).toBeNull();
    }
    expect((await a.rateLimit(req(ip), 10, 60_000, "auth"))?.status).toBe(429);
    expect((await b.rateLimit(req(ip), 10, 60_000, "auth"))?.status).toBe(429);
    expect(logged()).toHaveLength(0);
    await a.close();
    await b.close();
  });

  it("falls back to the in-memory limiter when Redis is down and recovers", async () => {
    const dead = createRateLimiter({ ...OPTS, redisUrl: "redis://127.0.0.1:1" });
    const ip = freshIp();
    expect(await dead.rateLimit(req(ip), 1, 60_000, "auth")).toBeNull();
    expect((await dead.rateLimit(req(ip), 1, 60_000, "auth"))?.status).toBe(429);
    expect(logged().filter((l) => l.includes("redis unavailable"))).toHaveLength(1);
    await dead.close();

    // kill the limiter's own connection, expect memory, then Redis again after openMs
    let own: LimiterClient | undefined;
    const rl = createRateLimiter({
      ...OPTS,
      openMs: 300,
      redisUrl: url,
      createClient: (u) => (own = defaultCreateClient(u)),
    });
    const ip2 = freshIp();
    expect(await rl.rateLimit(req(ip2), 2, 60_000, "auth")).toBeNull(); // on Redis
    const id = String(await own!.sendCommand(["CLIENT", "ID"]));
    const killer = createClient({ url });
    await killer.connect();
    await killer.sendCommand(["CLIENT", "KILL", "ID", id]);
    await killer.close();
    await new Promise((r) => setTimeout(r, 50));
    expect(await rl.rateLimit(req(ip2), 2, 60_000, "auth")).toBeNull(); // memory, 1 hit
    expect(await rl.rateLimit(req(ip2), 2, 60_000, "auth")).toBeNull(); // memory, 2 hits
    expect((await rl.rateLimit(req(ip2), 2, 60_000, "auth"))?.status).toBe(429);
    await new Promise((r) => setTimeout(r, 1500)); // open period over, client reconnected
    const ip3 = freshIp();
    expect(await rl.rateLimit(req(ip3), 1, 60_000, "auth")).toBeNull();
    expect(logged().filter((l) => l.includes("redis recovered"))).toHaveLength(1);
    await rl.close();
  });
});
