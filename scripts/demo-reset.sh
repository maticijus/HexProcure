#!/bin/sh
# Starts or resets the demo stack of compose.demo.yaml: reseeds its database and empties its uploads.
# No arguments, no questions, safe to run from cron. A failed seed leaves the demo app stopped.
set -eu
umask 077
export LC_ALL=C

die() { echo "demo-reset: $*" >&2; exit 1; }

[ $# -eq 0 ] || die "takes no arguments"
CDPATH='' cd -- "$(dirname -- "$0")/.."

# The project and the files are fixed here: COMPOSE_PROJECT_NAME and COMPOSE_FILE cannot move them.
demo() { docker compose -p hexprocure-demo -f compose.demo.yaml --env-file .env.demo "$@"; }

if ! grep -qs "^AUTH_SECRET=." .env.demo; then
  secret=$(od -An -tx1 -N 32 /dev/urandom | tr -d ' \n')
  [ ${#secret} -eq 64 ] || die "could not generate a secret"
  echo "AUTH_SECRET=$secret" >> .env.demo
fi

# The seed truncates every table, so check what it is about to hit. It sits behind a profile.
config=$(demo --profile seed config) || die "cannot read compose.demo.yaml"
require() { printf '%s\n' "$config" | grep -qE "$1" || die "the target is not the demo stack: $2"; }
require '^name: hexprocure-demo$' "project name"
require 'DATABASE_URL: [^ ]*/[A-Za-z0-9_]*demo[A-Za-z0-9_]*$' "database name"
require 'HEXPROCURE_DEMO: "1"$' "HEXPROCURE_DEMO"
if printf '%s\n' "$config" | grep -E 'DATABASE_URL: ' | grep -qvE '/[A-Za-z0-9_]*demo[A-Za-z0-9_]*$'; then
  die "the target is not the demo stack: a service points at another database"
fi

demo stop app
demo run --rm --build -T seed
demo up -d --build --wait app
