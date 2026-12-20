#!/usr/bin/env bash
# Builds the production image and checks that it really serves, MCP included:
#
#   scripts/image-smoke.sh            build `--target runtime`, then check it
#   scripts/image-smoke.sh <image>    check an image that already exists
#
# The unit, functional and E2E suites run from the full checkout, where every
# package resolves; only the image shows what the runtime stage left out. It
# boots against a disposable Postgres with MIGRATE_ON_START=true and checks:
#   - every production dependency resolves (scripts/image-deps-check.mjs)
#   - /api/health answers 200
#   - both OAuth discovery documents answer 200 with JSON
#   - /mcp without a token answers 401 with its WWW-Authenticate challenge
#
# Everything it creates carries this run's id and is removed at the end (an
# image passed as an argument stays). It builds for the machine it runs on:
# production is ARM64 and the CI runner is x86-64, so CI proves what is in the
# image, not the ARM64 binaries; run it on an ARM Mac for those.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUN="monkimoney-smoke-$$"
IMAGE="${1:-}"
BUILT=""
WORK="$(mktemp -d)"

cleanup() {
  docker rm -fv "$RUN-api" "$RUN-db" >/dev/null 2>&1 || true
  docker network rm "$RUN" >/dev/null 2>&1 || true
  if [[ -n "$BUILT" ]]; then docker image rm "$BUILT" >/dev/null 2>&1 || true; fi
  rm -rf "$WORK"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if [[ -z "$IMAGE" ]]; then
  IMAGE="$RUN:local"
  BUILT="$IMAGE"
  echo "image-smoke: building --target runtime"
  docker build --target runtime -t "$IMAGE" "$ROOT"
fi

echo "image-smoke: starting Postgres and the image"
docker network create "$RUN" >/dev/null
docker run -d --name "$RUN-db" --network "$RUN" \
  -e POSTGRES_USER=monkimoney -e POSTGRES_PASSWORD=monkimoney -e POSTGRES_DB=monkimoney \
  postgres:17-alpine >/dev/null
for _ in $(seq 1 60); do
  # Over TCP: the init phase of the Postgres image only listens on its socket.
  docker exec "$RUN-db" pg_isready -q -h 127.0.0.1 -U monkimoney && break
  sleep 1
done

# Docker picks a free host port, so several runs never collide.
docker run -d --name "$RUN-api" --network "$RUN" -p 127.0.0.1::3333 \
  -e APP_KEY=image-smoke-only-key-0123456789abcdef -e APP_URL=http://localhost:3333 \
  -e LOG_LEVEL=info -e REGISTRATION_OPEN=false -e SESSION_DRIVER=cookie \
  -e LIMITER_STORE=database -e SCHEDULER=off -e MIGRATE_ON_START=true \
  -e DB_HOST="$RUN-db" -e DB_PORT=5432 -e DB_USER=monkimoney -e DB_PASSWORD=monkimoney \
  -e DB_DATABASE=monkimoney "$IMAGE" >/dev/null
BASE="http://$(docker port "$RUN-api" 3333/tcp | head -1)"

failures=0
pass() { echo "  ok    $1"; }
fail() {
  echo "  FAIL  $1" >&2
  failures=$((failures + 1))
}

# request <curl arguments>: status in $STATUS, headers and body in $WORK.
request() {
  STATUS="$(curl -sS --max-time 10 -o "$WORK/body" -D "$WORK/headers" -w '%{http_code}' "$@" || true)"
}

for _ in $(seq 1 90); do
  STATUS="$(curl -s --max-time 5 -o /dev/null -w '%{http_code}' "$BASE/api/health" || true)"
  [[ "$STATUS" == 200 ]] && break
  # A crash at boot (env, migration) will not heal: stop waiting.
  [[ "$(docker inspect -f '{{.State.Running}}' "$RUN-api")" == true ]] || break
  sleep 1
done

echo "image-smoke: checking"
if [[ "$STATUS" == 200 ]]; then pass '/api/health 200'; else fail "/api/health answered $STATUS"; fi

if docker exec -i "$RUN-api" node --input-type=module - <"$ROOT/scripts/image-deps-check.mjs" >"$WORK/deps" 2>&1; then
  pass "$(cat "$WORK/deps")"
else
  fail "$(cat "$WORK/deps")"
fi

for path in /.well-known/oauth-protected-resource/mcp /.well-known/oauth-authorization-server; do
  request "$BASE$path"
  if [[ "$STATUS" == 200 ]] && grep -qi '^content-type: application/json' "$WORK/headers"; then
    pass "$path 200 JSON"
  else
    fail "$path answered $STATUS: $(head -c 300 "$WORK/body")"
  fi
done

request -X POST "$BASE/mcp" -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' -d '{}'
if [[ "$STATUS" == 401 ]] && grep -qi '^www-authenticate: Bearer .*resource_metadata=' "$WORK/headers"; then
  pass '/mcp 401 with its challenge'
else
  fail "/mcp answered $STATUS: $(head -c 300 "$WORK/body")"
fi

if ((failures > 0)); then
  echo "image-smoke: $failures check(s) failed; last lines of the image's log:" >&2
  docker logs --tail 40 "$RUN-api" >&2 || true
  exit 1
fi
echo "image-smoke: the image serves"
