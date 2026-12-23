#!/bin/sh
# One-command install with Docker Compose. stdout carries the result (URL, email, password);
# questions and progress go to stderr, so a caller can keep the password out of its log.
set -eu
umask 077
export LC_ALL=C
CDPATH='' cd -- "$(dirname -- "$0")/.."

die() { echo "install: $*" >&2; exit 1; }

unclear() { die "cannot read the $1 line in .env. Write it as $1=value"; }

# Prints the value of $1 in .env without its quotes, or nothing when it is missing or empty.
# A line that is not plainly NAME=value is refused: a wrong guess could lose a secret.
read_env() {
  [ -f .env ] || return 0
  found=$(sed -nE -e '/^[[:space:]]*#/d' -e "/^([^=:]*[^A-Za-z0-9_=:])?$1[[:space:]]*([=:]|\$)/p" .env)
  case $found in
    '') return 0 ;;
    *"$newline"*) die ".env has more than one $1 line. Keep one and run this again" ;;
    "$1="*) ;;
    *) unclear "$1" ;;
  esac
  value=$(printf '%s\n' "${found#*=}" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')
  case $value in
    \"*\"*\" | \'*\'*\' ) unclear "$1" ;;
    \"*\" | \'*\' ) value=${value#?}; value=${value%?} ;;
    [\"\'#]*) unclear "$1" ;;
  esac
  printf '%s\n' "$value"
}
newline='
'

# put_env NAME VALUE replaces the empty line of a name.
# The new file takes the place of the old one in one step, with mode 600.
new=''
trap 'rm -f "$new"' EXIT
trap 'exit 130' HUP INT TERM
put_env() {
  [ ! -L .env ] || die ".env is a link. Replace it with a file"
  new=$(mktemp ./.env.XXXXXX) || die "cannot write .env"
  {
    [ ! -f .env ] || awk -v name="$1=" 'index($0, name) != 1' .env
    printf '%s=%s\n' "$1" "$2"
  } > "$new"
  mv -f "$new" .env
}

# $1 random bytes as hex.
random_hex() { od -An -tx1 -N "$1" /dev/urandom | tr -d ' \n'; }

# Points at the password in .env, for a run that does not print it.
hint() { ! grep -q '^HEXPROCURE_FIRST_ADMIN_PASSWORD=.' .env || echo "If nobody has signed in yet, the first sign-in is in .env"; }

start() {
  docker compose up -d --build --wait >&2 || die "the stack did not start. See 'docker compose logs'. $(hint)"
  echo "URL: $url"
}

query() {
  printf '%s\n' "$1" |
    docker compose exec -T db sh -c 'psql -XqAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
}

docker compose up --help 2>/dev/null | grep -q -e '--wait' ||
  die "Docker with Compose v2 is required, in a version that has 'docker compose up --wait'"
if [ -e .env ] || [ -L .env ]; then
  [ -f .env ] && cat .env >/dev/null 2>&1 || die "cannot read .env"
fi

secret=$(read_env AUTH_SECRET)
port=$(read_env APP_PORT)
port=${port%%[[:space:]]*#*}
new_port=''
if [ -n "${APP_PORT:-}" ] && [ "$APP_PORT" != "$port" ]; then
  [ -z "$port" ] || die "APP_PORT is $APP_PORT in the shell and $port in .env. Change .env or unset the variable"
  port=$APP_PORT new_port=$APP_PORT
fi
case ${port:=3000} in
  *[!0-9.:]*) die "APP_PORT must be a port, or an address and a port" ;;
  *:*) url="http://$port" ;;
  *) url="http://localhost:$port" ;;
esac

if [ -n "$secret" ]; then
  chmod 600 .env || die "cannot set mode 600 on .env"
  [ -z "$new_port" ] || put_env APP_PORT "$new_port"
  echo "already installed"
  start
  hint
  exit 0
fi

email=$(read_env HEXPROCURE_FIRST_ADMIN_EMAIL)
password=$(read_env HEXPROCURE_FIRST_ADMIN_PASSWORD)
new_email=''
new_password=''
if [ -z "$email" ]; then
  email=${HEXPROCURE_FIRST_ADMIN_EMAIL:-}
  if [ -z "$email" ] && [ -t 0 ]; then
    printf 'Email of the first ADMIN (it cannot be changed later): ' >&2
    read -r email || true
  fi
  if [ -z "$email" ]; then
    email=admin@example.com
    echo "install: warning: the ADMIN email is $email. It gets no mail and cannot be changed later" >&2
  fi
  new_email=$email
elif [ "${HEXPROCURE_FIRST_ADMIN_EMAIL:-$email}" != "$email" ]; then
  die "HEXPROCURE_FIRST_ADMIN_EMAIL is $HEXPROCURE_FIRST_ADMIN_EMAIL in the shell and $email in .env. Change .env or unset the variable"
fi
case $email in
  *[!A-Za-z0-9._%+@-]* | *@*@*) die "HEXPROCURE_FIRST_ADMIN_EMAIL is not a supported email address" ;;
  *?@?*.?*) ;;
  *) die "HEXPROCURE_FIRST_ADMIN_EMAIL is not an email address" ;;
esac
case $password in
  *[[:space:]\$\\\"\'\#]*) die "HEXPROCURE_FIRST_ADMIN_PASSWORD in .env must not hold a space, \$, #, a quote or a backslash" ;;
esac
secret=$(random_hex 32) && generated=$(random_hex 12) && [ ${#secret} -eq 64 ] && [ ${#generated} -eq 24 ] ||
  die "could not generate random values"
[ -n "$password" ] || new_password=$generated

# A database from an earlier install keeps its users. The app then creates no account.
[ -f .env ] || touch .env || die "cannot write .env"
docker compose up -d --wait db >&2 || die "the database did not start. See 'docker compose logs db'"
users=0
has_table=$(query "SELECT to_regclass('users') IS NOT NULL") || die "the database did not answer"
[ "$has_table" = f ] || users=$(query "SELECT count(*) FROM users") || die "the database did not answer"

# AUTH_SECRET comes last: it marks the install, so a run that stopped before it starts over.
[ -z "$new_port" ] || put_env APP_PORT "$new_port"
if [ "$users" = 0 ]; then
  [ -z "$new_email" ] || put_env HEXPROCURE_FIRST_ADMIN_EMAIL "$new_email"
  [ -z "$new_password" ] || put_env HEXPROCURE_FIRST_ADMIN_PASSWORD "$new_password"
fi
put_env AUTH_SECRET "$secret"
start

if [ "$users" != 0 ]; then
  echo "The database already has users: no account was created. Sign in with an existing one."
  ! grep -q '^HEXPROCURE_FIRST_ADMIN_' .env || echo "The HEXPROCURE_FIRST_ADMIN_ lines in .env have no effect. Remove them."
  exit 0
fi

tries=0
until [ "$(query "SELECT count(*) FROM users WHERE email = lower('$email')")" = 1 ]; do
  tries=$((tries + 1))
  [ "$tries" -lt 30 ] || die "the app created no ADMIN account. See 'docker compose logs app'. $(hint)"
  sleep 2
done

echo "Email: $email"
echo "Password: ${new_password:-the one in .env}"
echo "Change the password after the first sign-in, then remove the two HEXPROCURE_FIRST_ADMIN_ lines from .env (docs/deployment.md, 9.3)."
echo "A second user is needed to approve what this ADMIN enters. Add one on the Users page."
