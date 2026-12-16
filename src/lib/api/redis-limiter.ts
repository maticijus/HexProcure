import { createHash, createHmac, randomUUID } from "node:crypto";
import { getAuthSecret } from "@/lib/auth-secret";
import { tooManyRequests } from "./request-guards";

/** Sliding window log in Redis sorted sets, one Lua script per operation, time from
 *  Redis TIME. Design and script spec: docs/rate-limiting.md (D3, D4, D8). */

export interface RedisCommandClient {
  sendCommand(args: string[]): Promise<unknown>;
}

const PREFIX = "hp:rl:v1:";
const MAX_PATHS_PER_CLIENT = 64;
const NOW = `local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)`;

const HIT = `${NOW}
local limit, window, cap = tonumber(ARGV[1]), tonumber(ARGV[2]), tonumber(ARGV[3])
local cutoff = now - window
redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', cutoff)
local key = KEYS[1]
if not redis.call('ZSCORE', KEYS[2], ARGV[4]) and redis.call('ZCARD', KEYS[2]) >= cap then
  key = KEYS[3]
end
redis.call('ZREMRANGEBYSCORE', key, '-inf', cutoff)
if redis.call('ZCARD', key) >= limit then
  local oldest = tonumber(redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')[2])
  return {0, math.max(1, math.ceil((oldest + window - now) / 1000))}
end
redis.call('ZADD', key, now, now .. ':' .. ARGV[5])
redis.call('PEXPIRE', key, window)
if key == KEYS[1] then
  redis.call('ZADD', KEYS[2], now, ARGV[4])
  redis.call('PEXPIRE', KEYS[2], window)
end
return {1, 0}`;

const CHECK = `${NOW}
local limit, window = tonumber(ARGV[1]), tonumber(ARGV[2])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - window)
if redis.call('ZCARD', KEYS[1]) >= limit then
  local oldest = tonumber(redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')[2])
  return {0, math.max(1, math.ceil((oldest + window - now) / 1000))}
end
return {1, 0}`;

const FAIL = `${NOW}
local window = tonumber(ARGV[1])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - window)
redis.call('ZADD', KEYS[1], now, now .. ':' .. ARGV[2])
redis.call('PEXPIRE', KEYS[1], window)
return 1`;

const sha1 = (s: string) => createHash("sha1").update(s).digest("hex");
const SCRIPTS = {
  hit: { body: HIT, sha: sha1(HIT) },
  check: { body: CHECK, sha: sha1(CHECK) },
  fail: { body: FAIL, sha: sha1(FAIL) },
};

// Hash key, computed once per bundle: rotating AUTH_SECRET resets all counters once.
let hashKey: Buffer | null = null;
function h(value: string): string {
  hashKey ??= createHmac("sha256", getAuthSecret()).update("hexprocure rate limit v1").digest();
  return createHmac("sha256", hashKey).update(value).digest("base64url").slice(0, 22);
}

/** One rate-limit bucket per client: an IPv6 address maps to its /64, an IPv4-mapped
 *  address to the IPv4 address; IPv4 and "direct" pass unchanged. */
export function clientBucket(ip: string): string {
  if (!ip.includes(":")) return ip;
  let text = ip;
  const tail = text.match(/^(.*:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (tail) {
    const [a, b, c, d] = tail.slice(2).map(Number);
    text = `${tail[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [left, right] = text.split("::");
  const l = left ? left.split(":") : [];
  const r = right === undefined ? [] : right ? right.split(":") : [];
  const groups = [...l, ...Array(8 - l.length - r.length).fill("0"), ...r].map((g) => parseInt(g, 16));
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    return `${groups[6] >> 8}.${groups[6] & 255}.${groups[7] >> 8}.${groups[7] & 255}`;
  }
  return `${groups.slice(0, 4).map((g) => g.toString(16)).join(":")}::/64`;
}

/** [path log, index, overflow log], all in one cluster slot. */
export function hitKeys(guard: "api" | "auth", ip: string, path: string): [string, string, string] {
  const base = `${PREFIX}{${guard}:${h(clientBucket(ip))}}`;
  return [`${base}:p:${h(path)}`, `${base}:idx`, `${base}:of`];
}

const normalisedEmail = (email: string): string => email.trim().toLowerCase().slice(0, 254);

export function emailKey(ip: string, email: string): string {
  return `${PREFIX}{email:${h(clientBucket(ip))}}:e:${h(normalisedEmail(email))}`;
}

function toResponse(reply: unknown): Response | null {
  const [allowed, retryAfterSec] = reply as [number, number];
  return Number(allowed) === 1 ? null : tooManyRequests(Number(retryAfterSec));
}

export function createRedisLimiter(client: RedisCommandClient) {
  async function run(script: keyof typeof SCRIPTS, keys: string[], args: string[]): Promise<unknown> {
    const { body, sha } = SCRIPTS[script];
    const tail = [String(keys.length), ...keys, ...args];
    try {
      return await client.sendCommand(["EVALSHA", sha, ...tail]);
    } catch (err) {
      if (!String((err as Error)?.message).startsWith("NOSCRIPT")) throw err;
      return client.sendCommand(["EVAL", body, ...tail]);
    }
  }

  return {
    async hit(q: { guard: "api" | "auth"; ip: string; path: string; limit: number; windowMs: number }) {
      const keys = hitKeys(q.guard, q.ip, q.path);
      const pathHash = keys[0].slice(keys[0].lastIndexOf(":") + 1);
      const reply = await run("hit", keys, [
        String(q.limit),
        String(q.windowMs),
        String(MAX_PATHS_PER_CLIENT),
        pathHash,
        randomUUID(),
      ]);
      return toResponse(reply);
    },
    async check(q: { ip: string; email: string; limit: number; windowMs: number }) {
      return toResponse(await run("check", [emailKey(q.ip, q.email)], [String(q.limit), String(q.windowMs)]));
    },
    async fail(q: { ip: string; email: string; windowMs: number }): Promise<void> {
      await run("fail", [emailKey(q.ip, q.email)], [String(q.windowMs), randomUUID()]);
    },
    async clear(q: { ip: string; email: string }): Promise<void> {
      await client.sendCommand(["DEL", emailKey(q.ip, q.email)]);
    },
  };
}
