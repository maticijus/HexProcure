import { createClient } from "@redis/client";
import { createRedisLimiter } from "./redis-limiter";
import { getRedisUrl } from "./redis-url";
import {
  checkLoginRateLimit,
  checkRateLimit,
  clearLoginFailures,
  getClientIp,
  recordLoginFailure,
} from "./request-guards";

/** Async facade over the in-memory guards (request-guards.ts) and the Redis limiter.
 *  With REDIS_URL unset it calls the sync guards and opens no connection. With it set,
 *  a failed or slow Redis opens a circuit and this node answers from memory.
 *  Design: docs/rate-limiting.md (D5, D7, D10). */

export interface LimiterClient {
  connect(): Promise<unknown>;
  sendCommand(args: string[]): Promise<unknown>;
  on(event: "error", listener: (err: unknown) => void): unknown;
  destroy(): void;
}

export interface RateLimiterOptions {
  /** undefined reads REDIS_URL on each call; null forces in-memory. */
  redisUrl?: string | null;
  deadlineMs?: number;
  connectMs?: number;
  openMs?: number;
  createClient?: (url: string) => LimiterClient;
}

export function defaultCreateClient(url: string): LimiterClient {
  return createClient({
    url,
    disableOfflineQueue: true, // while reconnecting, commands reject at once and the circuit handles it
    socket: { reconnectStrategy: (retries: number) => Math.min(250 * (retries + 1), 2000) },
  }) as unknown as LimiterClient;
}

class TimeoutError extends Error {
  constructor(public code: string) {
    super("timeout");
  }
}

/** Rejects with TimeoutError when `work` has not settled in `ms`. */
function within<T>(work: Promise<T>, ms: number, label: "timeout" | "connect timeout"): Promise<T> {
  work.catch(() => {}); // a late rejection of the loser must never surface as an unhandled rejection
  let timer: ReturnType<typeof setTimeout>;
  const started = Date.now();
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const lag = Math.max(0, Date.now() - started - ms);
      reject(new TimeoutError(label === "timeout" ? `timeout lag=${lag}` : "connect timeout"));
    }, ms);
  });
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
}

/** A stable code for the log, never the message (client errors can embed host, port and URL):
 *  the error code, else the first token of a Redis error reply (WRONGPASS, NOAUTH, OOM),
 *  else the error class, else "error". */
const errorCode = (err: unknown): string => {
  const e = err as { code?: unknown; name?: unknown; message?: unknown } | null;
  if (typeof e?.code === "string" && e.code) return e.code.slice(0, 60);
  const token = typeof e?.message === "string" ? e.message.split(" ")[0] : "";
  if (/^[A-Z]{2,20}$/.test(token)) return token;
  const name = typeof e?.name === "string" ? e.name : "";
  return name && name !== "Error" ? name.slice(0, 60) : "error";
};

export function createRateLimiter(options: RateLimiterOptions = {}) {
  const { deadlineMs = 100, connectMs = 1000, openMs = 30_000, createClient: make = defaultCreateClient } = options;
  const resolveUrl = () => (options.redisUrl !== undefined ? options.redisUrl : getRedisUrl());

  let url: string | null = null;
  let client: LimiterClient | null = null;
  let limiter: ReturnType<typeof createRedisLimiter> | null = null;
  let connecting: Promise<void> | null = null;
  let ready = false;
  let openUntil = 0; // circuit open while Date.now() < openUntil
  let degraded = false; // true from the open log line until the recovered log line
  let probing = false; // half-open: one call at a time tests Redis

  function drop() {
    const old = client;
    client = limiter = connecting = null;
    ready = false;
    try {
      old?.destroy();
    } catch {
      /* already closed */
    }
  }

  function trip(err: unknown) {
    openUntil = Date.now() + openMs;
    if (!degraded) {
      degraded = true;
      console.warn(`[rate-limit] redis unavailable (${errorCode(err)}), in-memory limits on this node for ${openMs / 1000}s`);
    }
    if (!ready) drop(); // a failed connect starts over on the next half-open try
  }

  async function connected(target: string) {
    if (!client || !limiter) {
      const created = make(target);
      client = created;
      // no listener would crash the process; a client that was dropped must not trip the current one
      created.on("error", (err) => {
        if (client === created) trip(err);
      });
      limiter = createRedisLimiter(created);
    }
    const [mine, mineLimiter] = [client, limiter];
    if (!ready) {
      connecting ??= Promise.resolve(mine.connect()).then(() => {
        if (client === mine) ready = true;
      });
      await within(connecting, connectMs, "connect timeout");
    }
    return mineLimiter;
  }

  async function run<T>(
    op: (l: ReturnType<typeof createRedisLimiter>) => Promise<T>,
    fallback: (bucket: boolean) => T,
  ): Promise<T> {
    const target = resolveUrl();
    if (!target) return fallback(false);
    if (url !== target) {
      drop();
      url = target;
    }
    if (Date.now() < openUntil) return fallback(true);
    const halfOpen = openUntil > 0;
    if (halfOpen) {
      if (probing) return fallback(true); // one probe tests Redis, everyone else stays on memory
      probing = true;
    }
    try {
      const l = await connected(target);
      const result = await within(op(l), deadlineMs, "timeout");
      if (Date.now() >= openUntil) {
        // closed or half-open and the probe worked: close the circuit
        openUntil = 0;
        if (degraded) {
          degraded = false;
          console.info("[rate-limit] redis recovered");
        }
      }
      return result;
    } catch (err) {
      trip(err);
      return fallback(true);
    } finally {
      if (halfOpen) probing = false;
    }
  }

  return {
    rateLimit(request: Request, limit: number, windowMs: number, guard: "api" | "auth"): Promise<Response | null> {
      const path = new URL(request.url).pathname.split("/").slice(0, 4).join("/");
      return run(
        (l) => l.hit({ guard, ip: getClientIp(request), path, limit, windowMs }),
        (b) => checkRateLimit(request, limit, windowMs, guard, b),
      );
    },
    loginRateLimit(request: Request, email: string, limit: number, windowMs: number): Promise<Response | null> {
      return run(
        (l) => l.check({ ip: getClientIp(request), email, limit, windowMs }),
        (b) => checkLoginRateLimit(request, email, limit, b),
      );
    },
    recordLoginFailureShared(request: Request, email: string, windowMs: number): Promise<void> {
      return run(
        (l) => l.fail({ ip: getClientIp(request), email, windowMs }),
        (b) => recordLoginFailure(request, email, windowMs, b),
      );
    },
    /** Also clears the in-memory pair, so a success wipes failures recorded during an outage. */
    async clearLoginFailuresShared(request: Request, email: string): Promise<void> {
      clearLoginFailures(request, email, Boolean(resolveUrl()));
      await run(
        (l) => l.clear({ ip: getClientIp(request), email }),
        () => undefined,
      );
    },
    /** For tests: close the connection. */
    async close(): Promise<void> {
      drop();
    },
  };
}

const shared = createRateLimiter();
export const rateLimit = shared.rateLimit;
export const loginRateLimit = shared.loginRateLimit;
export const recordLoginFailureShared = shared.recordLoginFailureShared;
export const clearLoginFailuresShared = shared.clearLoginFailuresShared;
