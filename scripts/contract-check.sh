#!/usr/bin/env bash
set -euo pipefail

port=3999
PORT=$port node server/main.ts &
server=$!
trap 'kill $server' EXIT

curl --silent --fail --retry 30 --retry-delay 1 --retry-connrefused "http://127.0.0.1:$port/api/health"
node generator/demo.ts --api "http://127.0.0.1:$port"
report=$(node contract/zai-tests.mjs --app "http://127.0.0.1:$port" --user "$ADMIN_USERNAME" --pass "$ADMIN_PASSWORD" --stage E1)
printf '%s\n' "$report"
if grep -q '✘' <<<"$report"; then exit 1; fi
