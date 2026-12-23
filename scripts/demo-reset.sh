#!/bin/sh
# Starts or resets the demo stack of compose.demo.yaml: reseeds its database and empties its uploads.
# No arguments, no questions, safe to run from cron. A failed build leaves the running demo as it was,
# a failed seed leaves the demo app stopped.
set -eu
umask 077
export LC_ALL=C

die() { echo "demo-reset: $*" >&2; exit 1; }

[ $# -eq 0 ] || die "takes no arguments"
command -v docker >/dev/null || die "docker is not on the PATH" # cron has a short PATH
CDPATH='' cd -- "$(dirname -- "$0")/.."

# The project and the files are fixed here: COMPOSE_PROJECT_NAME and COMPOSE_FILE cannot move them.
demo() { docker compose -p hexprocure-demo -f compose.demo.yaml --env-file .env.demo "$@"; }

# One run at a time. A killed run leaves its lock behind; after two hours the next run takes it over.
# The .env* lines of .gitignore and .dockerignore cover the name, so it does not change the build context.
lock=.env.demo.lock
[ -z "$(find "$lock" -prune -mmin +120 2>/dev/null)" ] || rmdir "$lock"
mkdir "$lock" || die "another reset is running. If none is, remove the empty folder $lock"
trap 'rmdir "$lock"' EXIT
trap 'exit 130' HUP INT TERM

touch .env.demo
chmod 600 .env.demo
if ! grep -q "^AUTH_SECRET=." .env.demo; then
  secret=$(od -An -tx1 -N 32 /dev/urandom | tr -d ' \n')
  [ ${#secret} -eq 64 ] || die "could not generate a secret"
  [ -z "$(tail -c 1 .env.demo)" ] || echo >> .env.demo # a last line without its newline would swallow the secret
  echo "AUTH_SECRET=$secret" >> .env.demo
fi

# The seed truncates every table, so check what it is about to hit. It sits behind a profile.
# An error of Compose here can quote a line of .env.demo, so it does not go to the log.
config=$(demo --profile seed config 2>/dev/null) || die "Compose cannot read compose.demo.yaml with .env.demo. Check the lines of .env.demo"
require() { printf '%s\n' "$config" | grep -qE "$1" || die "the target is not the demo stack: $2"; }
require '^name: hexprocure-demo$' "project name"
require 'DATABASE_URL: [^ ]*/[A-Za-z0-9_]*demo[A-Za-z0-9_]*$' "database name"
printf '%s\n' "$config" | sed -n '/^  app:$/,/^  [^ ]/p' | grep -qE '^ +HEXPROCURE_DEMO: "1"$' ||
  die "the target is not the demo stack: HEXPROCURE_DEMO is not 1 on the app"
if printf '%s\n' "$config" | grep -E 'DATABASE_URL: ' | grep -qvE '/[A-Za-z0-9_]*demo[A-Za-z0-9_]*$'; then
  die "the target is not the demo stack: a service points at another database"
fi

# A normal install in a folder named hexprocure-demo gets the same project name, and with it the same containers.
files=$(docker ps -a --filter label=com.docker.compose.project=hexprocure-demo --format '{{.Label "com.docker.compose.project.config_files"}}') ||
  die "docker does not answer"
if [ -n "$files" ] && printf '%s\n' "$files" | grep -qvE '^[^,]*/compose\.demo\.yaml$'; then
  die "project hexprocure-demo has containers from another Compose file"
fi

# Everything that takes long or can fail for outside reasons comes before the stop.
demo --profile seed build
demo stop app
demo run --rm -T seed
demo up -d --no-build --wait app
