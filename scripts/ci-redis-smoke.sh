#!/usr/bin/env bash
# Proves the built image rate-limits through Redis, not memory.
# Usage: ci-redis-smoke.sh <base-url> <redis-container>
set -euo pipefail

BASE=${1:?usage: ci-redis-smoke.sh <base-url> <redis-container>}
REDIS=${2:?usage: ci-redis-smoke.sh <base-url> <redis-container>}

fail() { echo "FAIL: $1" >&2; exit 1; }
rcli() { docker exec "$REDIS" redis-cli "$@"; }
scan() { rcli --scan --pattern "$1"; }
login() {
  curl -s --max-time 5 -o /dev/null -w '%{http_code}' -X POST \
    -H 'content-type: application/json' -H "origin: $BASE" -d '{}' \
    "$BASE/api/v1/auth/login" || true
}

# 1. wait until the limiter wrote a key (any health status counts)
ready=0
for _ in $(seq 1 90); do
  curl -s --max-time 5 -o /dev/null "$BASE/api/health" || true
  if [ -n "$(scan 'hp:rl:v1:{api:*' | head -1)" ]; then ready=1; break; fi
  sleep 1
done
[ "$ready" = 1 ] || fail "no hp:rl:v1:{api: key in Redis after 90 s, limiter not using Redis"

# 2. eleven logins: 1-10 not 429, 11 is 429
codes=()
for i in $(seq 1 11); do codes+=("$(login)"); done
echo "login status codes: ${codes[*]}"
for i in $(seq 0 9); do
  [ "${codes[$i]}" != 429 ] || fail "request $((i + 1)) was 429 (limit below 10)"
done
[ "${codes[10]}" = 429 ] || fail "request 11 was ${codes[10]}, expected 429"

# 3. the auth limiter keys live in Redis
keys=$(scan 'hp:rl:v1:{auth:*')
[ -n "$keys" ] || fail "no hp:rl:v1:{auth: key in Redis after the burst"

# 4. delete only those keys: a memory limiter would still refuse
while IFS= read -r k; do rcli DEL "$k" >/dev/null; done <<<"$keys"
after=$(login)
echo "login status after key delete: $after"
[ "$after" != 429 ] || fail "still 429 after deleting Redis auth keys (memory limiter)"
echo "OK: rate limiter state lives in Redis"
