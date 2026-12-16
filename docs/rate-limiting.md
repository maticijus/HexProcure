# Rate limiting: design for the Redis adapter

Status: design (T1, run hp-next-level-20261215). Base: tag `hpnl-w1-base` (0f0560d).
Audience: T2, who builds the adapter, and the operator who runs more than one node.

## The limiter as built

All state lives in process memory in `src/lib/api/request-guards.ts`. There are three guards, each with its own store, so one guard cannot starve another:

- `api` and `auth` are called from `src/middleware.ts` for every `/api/*` request. `auth` covers `/api/v1/auth/login` and `/api/v1/auth/register` (10 per minute). `api` covers everything else, with 300 per minute for GET and HEAD and 60 per minute for other methods. The key is the client bucket from `getClientIp` plus the first three path segments (`/api/v1/<segment>`). Login and register share one `auth` key per client because both reduce to `/api/v1/auth`.
- `email` is called from `src/app/api/v1/auth/login/route.ts`. The key is the client bucket plus the normalised email. Only rejected credentials count, a success clears the exact pair, and the window is 60 s.

The algorithm is a sliding window log: only allowed requests are recorded, a request is denied when the log already holds `limit` hits inside the window, and `retry-after` is `ceil((oldest + window - now) / 1000)`, at least 1. A client owns at most 64 live keys per store; further paths share one overflow log for that client. The store holds at most 10,000 keys in total, with a last-resort shared log beyond that. Email pairs never overflow; a full client evicts its own least recently used pair. With `TRUST_PROXY` unset every client is the single bucket `direct`.

The limits are per process. Behind a load balancer with N nodes a client gets up to N times each limit, and a restart resets every counter. The Redis adapter removes both effects.

## Decisions

### D1 Runtime

**Decision.** Rename `src/middleware.ts` to `src/proxy.ts` and its export from `middleware` to `proxy`. The function becomes `async`. Do not add a `runtime` export. The `matcher` config stays as it is.

**Reason.** The edge runtime has no `node:net`, so a Redis client cannot open a socket there. In Next 16.4.5 the proxy file convention runs on Node.js by default:

- `node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/proxy.md:11`: "The `middleware` file convention is deprecated and has been renamed to `proxy`."
- `proxy.md:23`: the file lives "inside `src` if applicable, so that it is located at the same level as `pages` or `app`", so the path is `src/proxy.ts`.
- `proxy.md:255`: "Proxy defaults to using the Node.js runtime. The `runtime` config option is not available in Proxy files. Setting the `runtime` config option in Proxy will throw an error."
- `proxy.md:272` and `proxy.md:300` show `export default async function proxy(req)`, so an async proxy is supported.
- `proxy.md:787-799`: the codemod only renames the file and the function.
- `proxy.md:806`: "`v16.0.0` Middleware is deprecated and renamed to Proxy. Proxy defaults to the Node.js runtime".

**Rejected alternative.** Keep `middleware.ts` on the edge runtime and reach Redis over an HTTP REST gateway. That needs an extra hosted service and a second credential, and adds an HTTP round trip to every API request. Also rejected: moving the limiter into each route handler. That means more than 20 route groups to touch, and a new route could forget the guard.

#### Spike (discarded, not committed)

These commands were run in worktree `hpnl-t1` at 0f0560d on 2026-12-15:

```bash
npm run build                                   # baseline, middleware.ts
git mv src/middleware.ts src/proxy.ts
git mv src/middleware.test.ts src/proxy.test.ts
# export function middleware( -> export function proxy(  ; test import and calls renamed
npm run build                                   # exit 0
hp_env t1 && hp_e2e_env t1 3101
npx playwright test tests/e2e/auth.spec.ts
```

The results:

- The baseline build prints `⚠ The "middleware" file convention is deprecated. Please use "proxy" instead.` The build after the rename prints no such line. Both builds print `ƒ Proxy (Middleware)` in the route summary.
- Baseline `.next/server/middleware-manifest.json` has one entry under `middleware`: `"name": "middleware"`, `"entrypoint": "server/edge/chunks/turbopack-node_modules_next_dist_esm_build_templates_edge-wrapper_0hgggqove5qw_.js"`. That entry is the edge bundle.
- After the rename, `middleware-manifest.json` has `"middleware": {}` and `"sortedMiddleware": []`, and `.next/server/functions-config-manifest.json` has `"/_middleware": { "runtime": "nodejs", ... }` with the same matcher. The bundle is `.next/server/middleware.js`.
- Playwright `tests/e2e/auth.spec.ts`: `6 passed (8.6s)`. That covers the redirect to `/login`, login, reload, and logout, all through the proxy.
- In a second build, `src/proxy.ts` imported `isIP` from `node:net` and answered a probe request. `next start` returned `{"node":"26.13.1","isIp":4}`, so the proxy runs on Node with `node:net` available.
- On the same server, 12 POSTs to `/api/v1/auth/register` without `RATE_LIMIT_AUTH_PER_MIN` returned `403` ten times and then `429 429`. The renamed proxy still enforces the `auth` guard.
- `.next/server/edge/` still existed after the second build. R1 saw it after a clean rebuild too, so it is not only a stale leftover. A check must therefore read the manifests and must not look at that directory.

#### Build check T2 must pass

Run from a clean `.next`. Both conditions must hold: an empty edge manifest alone would also pass when no proxy is detected at all, which means no guards.

```bash
set -o pipefail
rm -rf .next && npm run build 2>&1 | tee /tmp/hp_build.log   # exit code is the build's, not tee's
grep -c 'file convention is deprecated' /tmp/hp_build.log      # prints 0
node -e 'const m=require("./.next/server/middleware-manifest.json");const f=require("./.next/server/functions-config-manifest.json");const n=Object.keys(m.middleware).length,r=f.functions["/_middleware"]?.runtime;console.log("edge middleware entries:",n,"proxy runtime:",r);process.exit(n===0&&r==="nodejs"?0:1)'
# prints: edge middleware entries: 0 proxy runtime: nodejs   (exit 0)
```

T2 also confirms that the standalone output carries the client, for example `test -d .next/standalone/node_modules/@redis/client`. T1 installed nothing, so this path is unverified: if Turbopack bundles the client into the server chunks instead of tracing it, the directory is absent and the image check on port 3122 is the real test.

Do not `cat` the manifests into logs or docs. `middleware-manifest.json` can carry build encryption and signing keys in its `env` block.

### D2 Client library and exact version

**Decision.** Use `@redis/client`, pinned exactly at `6.4.0` (`"@redis/client": "6.4.0"`, no caret). Run `npm install --save-exact @redis/client@6.4.0 --ignore-scripts` in T2, not in T1.

**Evidence.** These checks were run on 2026-12-15 with `npm view` against registry.npmjs.org, reading public metadata only:

| Package | Published | `dependencies` | Install scripts | Notes |
| --- | --- | --- | --- | --- |
| `@redis/client@6.4.0` | 2026-11-23T13:14:21Z (22 days before 2026-12-15) | `{}` | none (`scripts` has only test, release, test:types, generate:metadata) | MIT, engines `node >= 20.0.0`, integrity `sha512-XEFSX0W1...t9nhw==` |
| `@redis/client@6.3.1` | 2026-10-29 | `{}` | none | fallback if 6.4.0 misbehaves |
| `@redis/client@5.12.5` | 2026-12-03 (12 days, too new) | `cluster-key-slot` | n/a | rejected |
| `redis@6.4.0` | | 5 `@redis/*` modules | n/a | rejected: pulls search, json, bloom, time-series |
| `ioredis@6.2.0` | | 5 packages including `debug` | n/a | rejected: larger tree |

The peer dependencies `@node-rs/xxhash` and `@opentelemetry/api` are both marked `optional: true` in `peerDependenciesMeta`, so npm does not install them. The tree is the one package. Node 22 (CI and `Dockerfile`) satisfies `>= 20`.

**Reason.** It has no dependencies and no install script, it is the official client, and its published date clears the 14-day rule.

**Rejected alternative.** `ioredis`: it is mature, but it adds five transitive packages and has no advantage for three scripts and one `DEL`.

**Not verified in T1.** The 6.x option and method names: the registry readme field is empty and T1 installs nothing. This design states behaviour. T2 confirms the names against the 6.4.0 typings before coding. The names to confirm are a per-command deadline (or none, and the facade races a timer), fail-fast while disconnected (`disableOfflineQueue` in 4.x and 5.x), a capped `reconnectStrategy`, and `sendCommand(args: string[])`.

### D3 Algorithm

**Decision.** Use a sliding window log in a Redis sorted set, one Lua script per operation, with time taken from Redis `TIME` inside the script. Semantics match the in-memory limiter: only allowed requests are recorded, entries at or before `now - window` are pruned, a request is denied when `ZCARD >= limit`, and `retry-after = max(1, ceil((oldest + window - now) / 1000))`.

**Reason.** One script per operation is atomic, so two nodes cannot both take the last slot. Redis time is one clock for every node, so node clock skew cannot widen or shrink the window. Same semantics means the existing tests describe the shared limiter too.

**Rejected alternative.** A fixed window (`INCR` plus `PEXPIRE`): a client sends `limit` requests at the end of one window and `limit` at the start of the next, so twice the auth limit (20 logins) gets through within about one second. Also rejected: a sliding window counter approximation. It is cheaper but not exact, and the existing tests assert exact counts.

### D4 Keys and bounds

**Decision.**

- **Prefix.** `hp:rl:v1:`. The `v1` lets a later format change ignore old keys, which expire on their own. Two HexProcure deployments on one Redis must use different database numbers in `REDIS_URL` (`redis://host:6379/2`).
- **Hashing.** `h(x) = base64url(HMAC-SHA256(k, x)).slice(0, 22)` (132 bits), where `k = HMAC-SHA256(AUTH_SECRET, "hexprocure rate limit v1")` is computed once per bundle. The client part is `clientBucket(getClientIp(request))` and the path part is the first three segments. The email part is the normalised email, the same as `loginEmail` today. Use `node:crypto`; the proxy runs on Node (D1). Rotating `AUTH_SECRET` resets all counters once; rotation already logs everyone out.
- **IPv6 bucketing.** `clientBucket(ip)` in `request-guards.ts` (re-exported by `redis-limiter.ts`) maps an IPv6 address to its /64 before hashing: expand `::` and any dotted IPv4 tail, keep the first four hextets, lowercase without leading zeros, and append `::/64` (`2001:db8:1:2::1` and `2001:db8:1:2:ffff::9` both become `2001:db8:1:2::/64`). An IPv4-mapped address (`::ffff:10.0.0.1`) becomes the plain IPv4 address. IPv4 and `direct` pass unchanged. One end site usually owns a whole /64, so per-address keys would give one attacker about 2^64 fresh `auth` budgets and `email` pairs. `getClientIp` still returns the full address. With `REDIS_URL` unset the in-memory guards stay per full address, so `request-guards.test.ts` stays untouched. With `REDIS_URL` set, the in-memory fallback uses the same `clientBucket`, so an outage does not widen the per-address budget (C2 finding 1). A NAT64 address in `64:ff9b::/96` folds to its embedded IPv4 address, like an IPv4-mapped address, because its first 64 bits are the same for every client.
- **Hash tag.** Every key of one client and guard shares the tag `{<guard>:<c>}`, so a script's keys sit in one cluster slot.
- **TTL.** Every key gets `PEXPIRE window` on each write, so it disappears when its newest entry leaves the window.

| Key | Type | Content |
| --- | --- | --- |
| `hp:rl:v1:{<guard>:<c>}:p:<p>` | sorted set | Log for guard `api` or `auth`, client hash `c`, path hash `p`. Member `<nowMs>:<nonce>`, score `nowMs`. |
| `hp:rl:v1:{<guard>:<c>}:idx` | sorted set | The client's live path keys. Member `p`, score = time of the last allowed hit. |
| `hp:rl:v1:{<guard>:<c>}:of` | sorted set | The client's shared overflow log. |
| `hp:rl:v1:{email:<c>}:e:<m>` | sorted set | Failed logins for client hash `c` and email hash `m`. |

The longest key is 64 bytes, however long the URL or email. The nonce is `crypto.randomUUID()` from the caller. Without it, two hits in the same millisecond write the same member and count once. The spike confirmed this: five calls in one `MULTI` all had one score, and only the nonce kept them apart (`ZCARD` 5).

**Per-client key cap.** This is the same rule as in memory: at most 64 live paths per client and guard, with further paths sharing the overflow log. Without the cap, a client that varies `/api/v1/<segment>` gets a fresh budget per segment and creates keys without bound. The `idx` set implements the cap inside the hit script. An entry leaves `idx` when its last hit leaves the window, which equals the in-memory "all hits expired" rule.

**Differences from the in-memory limiter.**

- There is no global 10,000-key cap and no last-resort log. In memory that cap is also a security control: once it is reached, new clients share one log, which caps an attacker who rotates addresses. In Redis, memory is bounded by `maxmemory`, but nothing bounds the number of clients. The per-client cap bounds keys per client, not clients. An attacker with many IPv4 addresses or many /64 prefixes gets one `auth` budget and one `email` pair per address or prefix, and the keys it creates push `volatile-ttl` into evicting other clients' logs. The /64 bucketing above makes that cost one /64 per budget instead of one address. A per-account limit across all clients is the upgrade if that ceiling matters; it is out of scope here.
- Email pairs have no per-client index or LRU eviction (D8).

**Recommended Redis settings.** Use a dedicated instance or database with `maxmemory 256mb` and `maxmemory-policy volatile-ttl`.

Every limiter key has a TTL, and a key's remaining TTL is never shorter than the `retry-after` it can produce. Redis evicts the key with the smallest TTL among `maxmemory-samples` sampled keys (default 5), not the global smallest. An evicted key frees its budget at most its remaining TTL early, which is at most one window. Preferring the smallest TTL in the sample still drops the least limiting state Redis sees.

What eviction of a live key means: that client and path, or that email pair, gets a fresh budget early. If an `idx` set is evicted, the client can open another 64 path keys. Both are bounded degradations and visible as `evicted_keys` in `INFO stats`.

`noeviction` is rejected because a full Redis then returns an OOM error to every write. Every node would open its circuit (D5) and fall back to per-node limits, which is worse than evicting a few keys. `allkeys-*` policies are rejected because they would also evict keys of other applications if the instance is shared.

Sizing: one client at worst holds 64 path logs of up to 300 entries for `api`, about 2 MB. A normal client holds a few kB.

**Rejected alternative.** An allowlist of the 22 real `/api/v1` segments plus one `other` bucket. It is tighter, but the proxy would need a route list that drifts from `src/app/api/v1`, and it changes the semantics D3 promises. Also rejected: plain SHA-256 without a key. IPv4 space and common emails can be reversed by dictionary from a Redis dump.

### D5 Outage behaviour

**Decision.** All three guards behave the same. Each bundle (D10) owns one Redis client and one circuit:

- **Deadline.** 100 ms per command, measured from the call. A command that has not settled by then counts as a failure. If it completes later its write stands, which costs at most one extra hit and errs on the strict side.
- **Connecting.** The first call in a bundle starts `connect()`. That call and every call that arrives while the connect is pending await the same connect promise, with a budget of 1000 ms (constant `CONNECT_MS`; a `rediss://` handshake can exceed 100 ms). The pending connect is not a failure and logs nothing. A connect error or the connect budget running out is a failure and opens the circuit. The 100 ms command deadline starts after the connect settles.
- **Failure.** A command error, the command deadline, a connect error or connect timeout, or a lost established connection (the client is reconnecting in the background and, with no offline queue, rejects commands at once). A `NOSCRIPT` reply is not a failure; the caller retries with `EVAL` once.
- **Open.** On failure the circuit opens for 30 s (constant `OPEN_MS = 30_000`). While open, every call goes straight to this node's in-memory guard in `request-guards.ts` without touching Redis.
- **Half-open.** After 30 s one call (the probe) tries Redis; every other call keeps using memory until the probe settles. Success closes the circuit at once and logs the recovery; failure opens it for another 30 s. While Redis is down, every failed background reconnect of an established client calls `trip` and restarts the 30 s period, so no probe is sent. Recovery comes up to 30 s after the last failed reconnect, about 32 s after Redis is back (the reconnect delay is capped at 2 s). A call that started before the circuit opened and succeeds late does not close it and does not log a recovery.
- **Login success while open.** `clearLoginFailuresShared` always clears the in-memory pair, but while the circuit is open it sends no `DEL`, and nothing is queued. Residual risk: a pair that already held failures in Redis before the outage keeps them, so after recovery that account can be locked out for the rest of the key TTL (at most 60 s) from the same client. Chosen over a queue or a retry because it is bounded by one window, needs no state, and a success while half-open or closed still deletes the key.
- **Log code.** The open line shows a stable code: the error code, the first token of a Redis error reply (`WRONGPASS`, `NOAUTH`, `OOM`), the error class, or `error`. Never the message. A late rejection after the 100 ms deadline is swallowed, and an `error` event from a client that was already dropped is ignored.
- **Fallback state.** The in-memory stores are never reset on a transition, so repeated outages do not reset the memory part. They hold no hits from the Redis periods, though: a client that cycles the circuit gets the Redis budget plus each node's memory budget, up to (N + 1) times the limit per window.
- **Log.** Exactly one line when the circuit opens and one when it closes again, never per request: `[rate-limit] redis unavailable (<code>), in-memory limits on this node for 30s` and `[rate-limit] redis recovered`. `<code>` is described in the Log code bullet above; a command that missed the deadline logs `timeout` followed by the event-loop lag in ms measured when the timer fired (`timeout lag=<ms>`), so an operator can tell a stalled node from a slow Redis. Never log `err.message`, the URL, or credentials: client errors can embed host, port and URL.
- **Client errors.** The client must have an `error` listener that only feeds the circuit. An `EventEmitter` with no `error` listener throws and would take down the process.

**What an attacker gains by forcing an outage.** Each guard becomes per node, so a client gets up to N times each limit behind N nodes. For `auth`, 10 N logins per minute instead of 10; for `email`, 10 N failures per pair. Cycling the circuit raises that to (N + 1) times the limit per window (Fallback state above). With the recommended `volatile-ttl` (D4), filling Redis memory leads to evictions, not errors. Two ways remain. One is network or host level, outside the application's control. The other is application side: the 100 ms deadline is a timer in the Node event loop. An attacker who saturates one node with heavy routes or plain volume stalls the loop past 100 ms. The expired timer runs in the timers phase before the Redis reply is read in the poll phase, so a healthy Redis counts as a failure and that bundle runs on memory for 30 s. The bound stays limit times N (or N + 1), but the open-circuit log then shows `timeout` with a large lag, not a Redis fault.

**Why not the alternatives.**

- **Fail-open** (no limit while Redis is down): an outage removes login brute-force protection completely. That is the worst outcome for the guard that matters most.
- **Fail-closed** (503): Redis becomes a hard dependency for the whole API including login. Any Redis restart, failover or network blip becomes a full outage, and an attacker who can degrade Redis turns that into a denial of service. Per-node fallback keeps the API up with a known, bounded loss: limit times N.
- **Shadow counting** (also recording every Redis-allowed hit in memory so the fallback starts warm) is rejected for now. It doubles the work on every request for a benefit that lasts one window per outage.

**Operator switch.** None now. To run on memory, unset `REDIS_URL` and restart. A switch can come when an operator asks for fail-closed.

### D6 Configuration

**Decision.**

- **Variable.** `REDIS_URL` is the only new variable. It accepts `redis://` and `rediss://` (TLS), with optional user, password, port and `/<db>`.
- **Unset.** Unset or empty means in-memory limits, exactly as today.
- **Validation.** `src/lib/api/redis-url.ts` exports `getRedisUrl(): string | null`, modelled on `getAuthSecret()` in `src/lib/auth-secret.ts`. It throws when `new URL(value)` fails, when the protocol is not `redis:` or `rediss:`, when the hostname is empty, or when the path is neither empty nor `/<non-negative integer>`. The error text is `REDIS_URL must be a redis:// or rediss:// URL`. It never contains the value, which may hold a password.
- **Startup.** `src/instrumentation.ts` calls `getRedisUrl()` right after `getAuthSecret()` (line 6). A malformed value stops startup in the same way. The facade also calls `getRedisUrl()` lazily in each bundle.
- **`TRUST_PROXY` warning.** When `REDIS_URL` is set and `TRUST_PROXY` is not `true`, `src/instrumentation.ts` logs one startup warning: `[rate-limit] REDIS_URL is set but TRUST_PROXY is not true: every client shares one rate-limit bucket across all nodes`. Without `TRUST_PROXY` every client is `direct`, so Redis turns the per-node `auth` budget into one budget for the whole cluster: one anonymous client sending 10 login POSTs per minute locks every user out. Warning, not refusal: a single node without a reverse proxy has the same one-bucket behaviour today, and refusing would block that setup. T2 writes the matching line under Operator notes.
- **Reachability.** Nothing connects at startup. The client connects lazily on the first limited request, which awaits the connect for up to 1000 ms (D5). An unreachable Redis therefore does not stop startup; the circuit handles it.

**Reason.** One variable matches the existing style (`DATABASE_URL`, `AUTH_SECRET`). Failing on a typo at startup is cheap, while failing on reachability would make Redis a boot dependency and break D5.

**Rejected alternative.** Separate `REDIS_HOST`, `REDIS_PORT` and `REDIS_PASSWORD` variables: more surface and no gain. Also rejected: a startup `PING` that blocks boot.

### D7 Code shape

**Decision.**

- **`request-guards.ts`.** Its synchronous functions stay the in-memory implementation and `src/lib/api/request-guards.test.ts` stays untouched. Two small edits are allowed:
  - Extract the 429 body into `export function tooManyRequests(retryAfterSec: number): Response`, which `limitedResponse` and the Redis path both use, so the body and header stay identical.
  - Fix the stale comment at line 9 ("Middleware runs on the edge runtime").
- **New `src/lib/api/redis-limiter.ts`.** It holds the three Lua scripts, the key builder and HMAC, and `createRedisLimiter(client)`. The `client` parameter is the minimal shape `{ sendCommand(args: string[]): Promise<unknown> }`. It sends `EVALSHA`, and `EVAL` once on `NOSCRIPT`. It maps replies `[1, 0]` to `null` and `[0, s]` to `tooManyRequests(s)`.
- **New `src/lib/api/rate-limit.ts`.** This is the async facade:
  - `rateLimit(request, limit, windowMs, guard: "api" | "auth")`
  - `loginRateLimit(request, email, limit, windowMs)`
  - `recordLoginFailureShared(request, email, windowMs)`
  - `clearLoginFailuresShared(request, email)`

  The four functions delegate to a module-level default built by `createRateLimiter(options)`, also exported for tests. `options` holds `redisUrl` (default `getRedisUrl()`), `deadlineMs` (100), `connectMs` (1000) and `openMs` (30000); tests pass short values here, never through env. With no URL it calls the sync functions directly. With a URL it owns the lazy client, the deadline and the circuit, and falls back to the sync functions. `createRedisLimiter(client)` in `redis-limiter.ts` stays without options: it only runs scripts. `clearLoginFailuresShared` always clears the in-memory pair too, so a success also wipes failures recorded during an earlier outage.
- **New `src/lib/api/redis-url.ts`.** `getRedisUrl()` (D6).
- **`src/proxy.ts`.** This is `src/middleware.ts` renamed by `git mv`. It has `export async function proxy` and `await rateLimit(...)` instead of `checkRateLimit(...)`.
- **`src/app/api/v1/auth/login/route.ts`.**
  - Line 39 becomes `await loginRateLimit(request, email, limitsPerMinute().auth, LOGIN_WINDOW_MS)`.
  - Line 24 becomes `await clearLoginFailuresShared(...)` and line 28 becomes `await recordLoginFailureShared(...)`.
  - Imports on lines 4 to 9 move to `@/lib/api/rate-limit`, except `limitsPerMinute`.
- **Stale references.** Update `src/app/page.tsx:3` (comment) and `docs/architecture.md:7` (`middleware.ts`) to say proxy. Leave `docs/research/fact-check-2026-10-21.md` alone; it is a dated record.

**Existing test lines that change.** All are in `src/middleware.test.ts`, which moves by `git mv` to `src/proxy.test.ts`. Line numbers are from `hpnl-w1-base`.

- Line 3, import path and identifier: `import { middleware } from "./middleware";` becomes `import { proxy } from "./proxy";`.
- Line 7 and line 58, identifier: `middleware(` becomes `proxy(`.
- Lines 19 to 23, `burst` becomes `async`: `let last = await call(...)` and `last = await call(...)` inside the loop.
- `await` plus an `async` test callback:
  - lines 33 and 34, test on line 32;
  - lines 39 and 40, test on line 37;
  - lines 44 and 45, test on line 43;
  - lines 49 to 52, test on line 48;
  - line 66, test on line 65;
  - lines 69 to 71, test on line 68.

  Each becomes `expect((await burst(...)).status)` or `expect((await bare(...)).status)`.
- Line 31, the describe text `"middleware API rate limits"`: rename to `"proxy API rate limits"`. This is a string only and optional.
- Line 4, `resetRateLimits` from `@/lib/api/request-guards`: unchanged. With `REDIS_URL` unset, the facade has no state of its own.

**Unchanged test files.**

- `src/app/api/v1/auth/login/route.test.ts` keeps line 6 (`checkRateLimit, resetRateLimits`), line 26 (`resetRateLimits()`) and line 78 (sync `checkRateLimit` flood). With `REDIS_URL` unset, the facade uses the same in-memory stores, so the flood still lands in the `api` store and the login still uses the `email` store.
- `vitest` must not see a `REDIS_URL`. `.env.test` has none; the Redis tests read `TEST_REDIS_URL` (D9).
- `request-guards.test.ts` is untouched.

**Reason.** The facade keeps the 331-line in-memory test suite as the specification of semantics, and keeps the unset-`REDIS_URL` path byte-for-byte the current behaviour.

**Rejected alternative.** Making `request-guards.ts` itself async with a pluggable store. Every existing test would change, and the fallback would need a second copy of the same code anyway.

### D8 Login failure guard on Redis

**Decision.** There are three operations on one key, `hp:rl:v1:{email:<c>}:e:<m>`:

- **Check.** Script `check` prunes and compares `ZCARD` to `limit`. It records nothing and never creates the key.
- **Record failure.** Script `fail` prunes, `ZADD now <now>:<nonce>`, `PEXPIRE window`.
- **Clear.** `DEL` of the exact pair key. A single command, so no script.

**What replaces the in-memory LRU eviction.** TTL expiry plus the `auth` guard. The in-memory LRU exists because the process store has a 10,000-key cap. In Redis, a client can create pair keys only as fast as it can reach the login route, and the `auth` guard in the proxy caps that at `RATE_LIMIT_AUTH_PER_MIN` per client cluster-wide (10 by default). So one client holds at most about 10 live pairs per window, or 10 N while the proxy runs on its fallback. Each pair expires 60 s after its newest failure. Beyond that, `maxmemory` with `volatile-ttl` bounds the total.

A per-client index with LRU deletion would also need the script to delete a key it does not receive in `KEYS`, which Redis scripting rules forbid.

**Race.** Check and record are separate calls around the password check, as in memory today. Concurrent wrong passwords from one client can overshoot the limit by the number in flight. The `auth` guard bounds that number.

**Rejected alternative.** One combined "check and record" script before the password check. That would count successful logins, which breaks "only rejected credentials count".

### D9 Test plan

**Decision.** Three layers.

**Unit tests (fake client, always run, carry the coverage gate).** `vitest.config.ts` gates `src/lib/api/**` at 80 %, and Redis tests are skipped without Redis, so the fake must cover `redis-limiter.ts` and `rate-limit.ts` on its own. The fake implements `sendCommand` and returns canned replies, rejects, or never settles.

1. With `REDIS_URL` unset, the facade answers like the sync functions. `src/proxy.test.ts` and `route.test.ts` pass with only the D7 changes.
2. Key builder: a 10 kB path and a 254-character email both give keys of 64 bytes or less. The same input gives the same key. Neither the IP nor the email appears in the key. `clientBucket`: `2001:db8:1:2::1` and `2001:db8:1:2:ffff::9` give one key, `2001:db8:1:3::1` another, `::ffff:10.0.0.1` the same key as `10.0.0.1`, and `direct` stays `direct`.
3. Reply mapping: `[1, 0]` gives `null`. `[0, 7]` gives 429 with `retry-after: 7` and body code `RATE_LIMITED`.
4. `NOSCRIPT` leads to exactly one `EVAL`.
5. Circuit, with `vi.useFakeTimers()`:
   - A rejection gives the in-memory decision and one log line. The line contains neither `redis://` nor the fake password.
   - A second failure inside 30 s gives no second log line and no Redis call.
   - After 30 s Redis is tried again, and success logs `redis recovered`.
6. Deadline: a fake that never settles yields the in-memory decision once 100 ms have passed.
7. Connecting: a fake whose connect resolves after 50 ms serves the first call from Redis, with no log line and a closed circuit. A fake whose connect never settles yields the in-memory decision after 1000 ms and opens the circuit with one log line.
8. `clearLoginFailuresShared` clears both the Redis key and the in-memory pair.
9. `getRedisUrl` (`src/lib/api/redis-url.test.ts`):
   - unset or empty gives `null`;
   - `redis://h:6379/0` and `rediss://u:p@h` are accepted;
   - `http://h`, `localhost:6379`, `redis://` and `redis://h/x` throw;
   - the error text contains no part of the value.
   - startup logs the `TRUST_PROXY` warning once when `REDIS_URL` is set and `TRUST_PROXY` is not `true`, and not otherwise.

**Real Redis tests (`TEST_REDIS_URL`, `describe.skipIf(!process.env.TEST_REDIS_URL)`).** Each test stubs `TRUST_PROXY=true` (`vi.stubEnv`) and sends a fresh random client address in `x-forwarded-for`, so parallel worktrees on one Redis never share keys. Without the stub every request is `direct` and worktrees share keys. No test runs `FLUSHDB` or `CLIENT PAUSE`: both hit other worktrees.

10. Script parity:
   - limit, then 429;
   - expiry, by seeding entries with `ZADD` at `TIME - window - 1` and expecting them pruned;
   - `retry-after` from the oldest entry, by seeding at `TIME - window + 2500` and expecting `3`;
   - `PTTL` at most the window;
   - five calls in one `MULTI` all counted (`ZCARD` 5).
11. Cap: the 65th new path goes to the overflow log, overflow paths share one budget, and an indexed path keeps its own key.
12. Two limiter instances on two connections share one budget: 5 `auth` hits on each, then the 11th is denied on both.
13. Email: `limit` failures, then check denies. Clear, then check allows. Another client is unaffected.
14. Outage and recovery: a limiter on `redis://127.0.0.1:1` answers from memory within the deadline and logs once. A limiter on the real Redis runs `CLIENT KILL ID <own id>` on its own connection, falls back, and is back on Redis after the open period. The test passes a short `openMs` to `createRateLimiter` (D7), not through env.

**The spike already ran the three scripts by hand** against `redis:7-alpine` (7.4.9) on `127.0.0.1:6380`, database 15, under a throwaway prefix that was deleted afterwards. The results:

- `hit` with limit 3 gave `1 0`, `1 0`, `1 0`, `0 60`;
- after seeding expired entries the next hit returned `1 0`;
- seeded at `now - 60000 + 2500`, it returned `0 3`;
- with a cap of 2, a new path went to `:of` and an indexed path kept its own key;
- `fail` three times, then `check` returned `0 60`;
- `DEL`, then `check` returned `1 0`;
- `check` on a missing key created nothing.

**CI.** Add a service to job `verify` in `.github/workflows/ci.yml` and set the variable:

```yaml
      redis:
        image: redis:7-alpine
        ports: ["6379:6379"]
        options: >-
          --health-cmd "redis-cli ping" --health-interval 5s --health-timeout 5s --health-retries 10
    env:
      TEST_REDIS_URL: redis://localhost:6379
```

The `e2e` job stays on memory, with no `REDIS_URL`. A gate run that includes the adapter exports `TEST_REDIS_URL`. A skipped Redis test there is a failed gate: check the vitest summary for skipped tests in `redis-limiter` and `rate-limit` files.

**Two-node check (T2, ports 3112 and 3113).** Two `next start` processes with one `REDIS_URL`, one database and `RATE_LIMIT_AUTH_PER_MIN` unset. Send 6 POST logins with wrong passwords to `/api/v1/auth/login` on 3112 and 4 on 3113, each with its own port's origin (`origin: http://localhost:3112` on 3112, `http://localhost:3113` on 3113), and a different email per request so only the `auth` guard is exercised. Each answers 403. The 11th POST on either port returns 429. A POST carrying the wrong port's origin stops at the CSRF check with 403 and never counts, because `checkCsrfOrigin` runs before the limiter and accepts only the request's own host or `ALLOWED_ORIGINS`. GET to `/api/v1/auth/register` also works: it needs no origin, counts on `auth` (`src/middleware.test.ts:51`) and answers 405 while allowed. The coordinator picks one variant for T2's acceptance; both prove the shared budget. No warm-up request is needed: the first call awaits the connect (D5). Repeat with Redis stopped: each node allows 10 on its own, and one `redis unavailable` line per node appears in the log.

**Rejected alternative.** A Lua script that takes `now` from an argument for tests. It would let a test control time, but production code would carry a test hook and D3's single clock would no longer be guaranteed. Seeding entries relative to `TIME` gives the same coverage.

### D10 Module state

**Decision.**

- **Split.** Keep the split: the proxy bundle uses only `api` and `auth`, and the route handler bundle uses only `email`. Each bundle creates its own lazy client and circuit on first use, so one process opens at most two Redis connections, and none until the first limited request. Nothing is shared through `globalThis`.
- **Half-open.** A state with one bundle on Redis and the other on fallback is acceptable, because the guards are independent:
  - Proxy on fallback, route on Redis: `api` and `auth` are per node (N times the limit) while `email` stays cluster-wide.
  - Proxy on Redis, route on fallback: `email` is per node, but `auth` still caps login attempts per client cluster-wide at 10 per minute. That makes the `email` loss small.
- **Logging.** Each bundle logs its own open and close lines, so the log shows which one degraded.

**Evidence (second spike, discarded).** `request-guards.ts` exported a module-level `Math.random()` and incremented a `globalThis` counter at load. The proxy, `/api/health` and `/api/v1/auth/login` each reported both values from one `next start` process:

- proxy: `proxyModule 0.6488...`;
- health: `routeModule 0.1452...`;
- login: `loginModule 0.1452...`;
- the global counter read `2` from all three after warm-up.

So there are two module instances per process: one for the proxy and one shared by the route handlers. Both see the same `globalThis`.

**Reason.** `proxy.md:17-19`: "Proxy is meant to be invoked separately of your render code and in optimized cases deployed to your CDN for fast redirect/rewrite handling, you should not attempt relying on shared modules or globals." Sharing one client through `globalThis` works on a plain Node server today. It would break the day the proxy is deployed separately, and it would save only one connection per process.

**Rejected alternative.** One process-wide client and circuit on `globalThis`. It gives one connection and one circuit, but relies on what `proxy.md:19` says not to rely on. Also rejected: moving the `email` guard into the proxy. The proxy cannot know whether the password was wrong without reading the body and duplicating the login.

## Redis script specification

All scripts read time as `local t = redis.call('TIME'); local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)`. All numbers arrive as strings in `ARGV`. Replies are Lua tables `{allowed, retryAfterSec}`, where allowed is 1 or 0. Load the scripts with `SCRIPT LOAD` lazily, call them with `EVALSHA`, and on `NOSCRIPT` call `EVAL` once.

### Script `hit` (guards `api` and `auth`)

The `KEYS` are:

- `KEYS[1]`: path log `hp:rl:v1:{<guard>:<c>}:p:<p>`;
- `KEYS[2]`: index `...:idx`;
- `KEYS[3]`: overflow `...:of`.

The `ARGV` values are:

- `ARGV[1]`: limit;
- `ARGV[2]`: window in ms;
- `ARGV[3]`: per-client cap, 64;
- `ARGV[4]`: path hash `p`;
- `ARGV[5]`: nonce.

```lua
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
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
return {1, 0}
```

### Script `check` (guard `email`, before the password check)

`KEYS[1]` is the pair key. `ARGV[1]` is the limit and `ARGV[2]` the window in ms.

```lua
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local limit, window = tonumber(ARGV[1]), tonumber(ARGV[2])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - window)
if redis.call('ZCARD', KEYS[1]) >= limit then
  local oldest = tonumber(redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')[2])
  return {0, math.max(1, math.ceil((oldest + window - now) / 1000))}
end
return {1, 0}
```

### Script `fail` (guard `email`, after a rejected password)

`KEYS[1]` is the pair key. `ARGV[1]` is the window in ms and `ARGV[2]` the nonce. The reply is `1`.

```lua
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local window = tonumber(ARGV[1])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - window)
redis.call('ZADD', KEYS[1], now, now .. ':' .. ARGV[2])
redis.call('PEXPIRE', KEYS[1], window)
return 1
```

### Clear

`DEL hp:rl:v1:{email:<c>}:e:<m>`, followed by the in-memory `clearLoginFailures(request, email)`.

### Call parameters

| Caller | Script | limit | window | Other |
| --- | --- | --- | --- | --- |
| `src/proxy.ts`, `/api/v1/auth/*` | `hit`, guard `auth` | `limitsPerMinute().auth` | 60000 | cap 64 |
| `src/proxy.ts`, GET or HEAD | `hit`, guard `api` | `limitsPerMinute().read` | 60000 | cap 64 |
| `src/proxy.ts`, other methods | `hit`, guard `api` | `limitsPerMinute().mutation` | 60000 | cap 64 |
| login route, before `login()` | `check` | `limitsPerMinute().auth` | 60000 | |
| login route, `FORBIDDEN` | `fail` | | 60000 | |
| login route, success | `DEL` | | | |

Reads and mutations of one path share one `api` log, as in memory today. The read limit is 300 and the mutation limit 60 against the same entries.

## Failure table

| Guard | Caller | Redis healthy | Redis error or 100 ms deadline | Circuit open (30 s) | Attacker gain from a forced outage |
| --- | --- | --- | --- | --- | --- |
| api | `src/proxy.ts`, every `/api/*` except auth | `hit` decides, cluster-wide | This request uses the in-memory `checkRateLimit`, the circuit opens, one log line | In-memory `checkRateLimit` on this node, no Redis call | Read and mutation limits times N nodes per client, (N + 1) when the circuit cycles; a stalled event loop on one node is enough to open its circuit |
| auth | `src/proxy.ts`, `/api/v1/auth/login` and `/register` | `hit` decides, cluster-wide | Same as `api`, using `checkRateLimit(..., "auth")` | In-memory, per node | 10 N login or register attempts per client per minute instead of 10, 10 (N + 1) when the circuit cycles; same event-loop trigger |
| email | `src/app/api/v1/auth/login/route.ts` | `check`, `fail`, `DEL` decide, cluster-wide | `checkLoginRateLimit`, `recordLoginFailure` or `clearLoginFailures` in memory, the circuit opens, one log line | In-memory, per node; a success still clears both | 10 N failures per email and client pair, 10 (N + 1) when the circuit cycles, still capped by `auth` if the proxy is on Redis; same event-loop trigger |

With `REDIS_URL` unset, every guard behaves as today and no circuit exists. A malformed `REDIS_URL` stops startup (D6).

## Test plan

This is D9, in order of execution:

1. Unit tests with the fake client in `src/lib/api/redis-limiter.test.ts` and `src/lib/api/rate-limit.test.ts`, plus `src/lib/api/redis-url.test.ts`. These always run and carry the coverage gate.
2. Real Redis tests in the same files under `describe.skipIf(!process.env.TEST_REDIS_URL)`: script parity, cap, shared budget, email, outage and recovery.
3. Existing suites unchanged in meaning: `request-guards.test.ts` untouched, `src/proxy.test.ts` with the D7 edits, and `route.test.ts` untouched.
4. The build check from D1.
5. `npx playwright test tests/e2e/auth.spec.ts` on the proxy build, which is memory mode.
6. The two-node check on ports 3112 and 3113, with Redis up and then Redis down.
7. CI: the `verify` job with the `redis:7-alpine` service and `TEST_REDIS_URL`.

## Operator notes

Written by T2. Everything here describes the code as built.

- **Switch on.** Set `REDIS_URL=redis://host:6379/<db>` (or `rediss://` for TLS) on every node and restart. **Switch off:** unset it and restart; limits are per process again, exactly as before. A malformed value stops startup with `REDIS_URL must be a redis:// or rediss:// URL`. The message never contains the value.
- **`TRUST_PROXY=true` on every node.** Without it every client is the single bucket `direct`, and Redis turns the per-node `auth` budget into one budget for the whole cluster: one anonymous client sending 10 login POSTs per minute locks every user out. The app logs `[rate-limit] REDIS_URL is set but TRUST_PROXY is not true: every client shares one rate-limit bucket across all nodes` once at startup. It warns and does not refuse, because a single node without a proxy has the same one-bucket behaviour today.
- **Dedicated instance or database.** Keys start with `hp:rl:v1:`. Two HexProcure deployments on one Redis must use different database numbers. Recommended: `maxmemory 256mb` and `maxmemory-policy volatile-ttl` (D4). Watch `evicted_keys` in `INFO stats`: a live key that is evicted gives that client or email pair a fresh budget early.
- **Connections.** Nothing connects at startup. Each process opens at most two connections, one for the proxy bundle and one for the route handlers (D10), on the first limited request.
- **Outage.** Each bundle logs one line when its circuit opens and one when it closes, never per request:
  - `[rate-limit] redis unavailable (<code>), in-memory limits on this node for 30s`
  - `[rate-limit] redis recovered`

  `<code>` is the error code, for example `ECONNREFUSED`, or `timeout lag=<ms>` when a command missed the 100 ms deadline (a large lag points at a stalled node, not at Redis). While open, each node answers from its own memory, so a client gets up to N times each limit behind N nodes; while Redis is down no probe is sent, because every failed background reconnect restarts the 30 s period. Recovery comes up to 30 s after the last failed reconnect, about 32 s after Redis is back. The log never carries the URL, host, password or error message.
- **Secrets.** Client keys are HMAC hashes keyed from `AUTH_SECRET`, so a Redis dump holds no IP or email. Rotating `AUTH_SECRET` resets all counters once.
- **What stays single-node.** Redis shares only the rate limits. The dispatch scheduler, the upload directory and the CSV directory are covered in `docs/deployment.md`, "Running more than one app instance".
- **Tests.** Real-Redis tests run only with `TEST_REDIS_URL` set (CI sets it for job `verify`); the fake-client tests always run and carry the coverage gate.
