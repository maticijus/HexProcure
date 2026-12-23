#!/bin/sh
# One-command install with Docker Compose. stdout carries the result (URL, email, password);
# progress goes to stderr, so a caller can keep the password out of its log.
set -eu
cd "$(dirname "$0")/.."

die() { echo "install: $*" >&2; exit 1; }
docker compose version >/dev/null 2>&1 || die "Docker with Compose v2 is required"

start() { docker compose up -d --build --wait >&2; }

if [ -f .env ] && grep -Eq "^AUTH_SECRET=[\"']?[^\"'[:space:]#]" .env; then
  echo "already installed"
  start
  exit 0
fi

email=${HEXPROCURE_FIRST_ADMIN_EMAIL:-admin@example.com}
case $email in
  *[!A-Za-z0-9._%+@-]*) die "HEXPROCURE_FIRST_ADMIN_EMAIL holds an unsupported character" ;;
  *?@?*.?*) ;;
  *) die "HEXPROCURE_FIRST_ADMIN_EMAIL is not an email address" ;;
esac

# $1 random bytes as hex.
random_hex() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex "$1"
  else
    docker run --rm postgres:16-alpine sh -c "head -c $1 /dev/urandom | od -An -tx1 | tr -d ' \n'"
  fi
}
secret=$(random_hex 32)
password=$(random_hex 12)
[ ${#secret} -eq 64 ] && [ ${#password} -eq 24 ] || die "could not generate random values"

# Other settings of an existing .env are kept.
umask 077
{
  if [ -f .env ]; then
    grep -Ev '^(AUTH_SECRET|HEXPROCURE_FIRST_ADMIN_EMAIL|HEXPROCURE_FIRST_ADMIN_PASSWORD)=' .env || true
  fi
  printf 'AUTH_SECRET=%s\n' "$secret"
  printf 'HEXPROCURE_FIRST_ADMIN_EMAIL=%s\n' "$email"
  printf 'HEXPROCURE_FIRST_ADMIN_PASSWORD=%s\n' "$password"
} > .env.new
chmod 600 .env.new
mv .env.new .env

start || die "the stack did not start. See 'docker compose logs'. The first ADMIN password is in .env"

tries=0
until docker compose exec -T app node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" >&2; do
  tries=$((tries + 1))
  [ "$tries" -lt 30 ] || die "/api/health did not answer. The first ADMIN password is in .env"
  sleep 2
done

port=${APP_PORT:-$(sed -n 's/^APP_PORT=//p' .env | tail -n 1)}
echo "URL: http://localhost:${port:-3000}"

# A database from an earlier install keeps its users, and the new password then opens nothing.
if ! docker compose logs app 2>/dev/null | grep -q '\[first-admin\] created'; then
  echo "The database already has users: no account was created. Sign in with an existing one."
  exit 0
fi

echo "Email: $email"
echo "Password: $password"
echo "A second user is needed to approve what this ADMIN enters. Add one on the Users page."
