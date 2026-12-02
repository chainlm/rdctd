#!/usr/bin/env bash
# Rolls a release out to the Coolify service (.github/workflows/images.yml, job `deploy`), one container at a time:
# Postgres is never restarted and the public API keeps answering throughout (deploy/coolify/README.md, "Indexer:
# mavi/yeşil").
#
#   0. The compose file: the Coolify service keeps its own copy of deploy/coolify/docker-compose.yml. When the repo's
#      differs, it is written through the API, so nobody pastes it by hand; api, web and xbot are then brought up
#      again so a changed definition reaches them (compose recreates a container only when its definition changed).
#      A token without the right to update the service leaves a warning and the rollout goes on with the old copy.
#   1. Which indexer slot is live and what it indexes: the public API's /lag (`slot`, `indexing`: the schema its views
#      point at). The database is the only truth here; no variable has to be kept in step with it.
#   2. Same indexing id as this release: the live slot is not touched (it keeps indexing without a pause).
#      A new indexing id: the idle slot is pointed at idx-<id> and started; it
#      backfills into its own schema while the live one keeps serving, and once caught up Ponder swaps the views of
#      ballast_live to it. When /lag names the new slot (bounded by SWITCH_TIMEOUT_MIN), the old slot is switched off.
#      No slot live yet (the first run after the move from the single indexer): blue is started and the API comes up
#      on the old index's data until blue takes over.
#   3. api, web, xbot and keeper are recreated one by one, only those whose image changed.
#   4. The API and the site must report this release's source hashes.
#   No /lag and no slot running (the database was emptied for another chain, docs/MAINNET.md §6): blue is started on
#   this release's index, then api, web and xbot; the database's chain claim (scripts/indexer-entry.mjs) stops any
#   container whose chain does not match.
#
# Coolify API (v4.7.6, verified against its source): GET|PATCH /services/{uuid} (docker_compose_raw, base64; Coolify's
# API reference: "Update service by UUID", team-admin token), GET /services/{uuid}/applications, PATCH|POST
# /services/{uuid}/envs, POST /services/{uuid}/applications/{app}/start?latest=true (pull, `compose up -d --no-deps`
# of that one service) and .../stop. The token needs the read, write and deploy abilities. Response bodies are never
# printed (the Actions log is public; env listings carry secrets): only status codes and Coolify's short message.
#
# Environment: COOLIFY_URL, TOKEN, SERVICE (the service uuid), API, SITE (public addresses), INDEXER_HASH, INDEXING
# (12 hex), WEB_HASH, XBOT_BUILT, KEEPER_BUILT (true|false), SWITCH_TIMEOUT_MIN [60], POLL_S [20].
set -euo pipefail

SWITCH_TIMEOUT_MIN=${SWITCH_TIMEOUT_MIN:-60}
POLL_S=${POLL_S:-20}
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
summary() { echo "$*"; if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then echo "- $*" >> "$GITHUB_STEP_SUMMARY"; fi; }
fail() { echo "::error::$*"; exit 1; }

# coolify METHOD PATH [JSON]: prints the HTTP status; the body stays in $TMP/body
coolify() {
  local args=(-sS -m 30 -X "$1" -o "$TMP/body" -w '%{http_code}' -H "Authorization: Bearer $TOKEN" -H 'Accept: application/json')
  if [ -n "${3:-}" ]; then args+=(-H 'Content-Type: application/json' --data "$3"); fi
  curl "${args[@]}" "$COOLIFY_URL/api/v1$2" || echo 000
}
said() { jq -r '.message // empty' "$TMP/body" 2>/dev/null | head -c 200 || true; }

app_uuid() { awk -v n="$1" '$1 == n { print $2 }' "$TMP/apps"; }
app_status() { awk -v n="$1" '$1 == n { print $3 }' "$TMP/apps"; }

set_env() {
  local body code
  body=$(jq -nc --arg k "$1" --arg v "$2" '{key: $k, value: $v}')
  code=$(coolify PATCH "/services/$SERVICE/envs" "$body")
  if [ "$code" = 404 ]; then code=$(coolify POST "/services/$SERVICE/envs" "$body"); fi
  case "$code" in 2*) echo "env $1=$2" ;; *) fail "setting $1 answered $code: $(said)" ;; esac
}

# start (pull and recreate if changed) or stop one compose service of the Coolify service
app() {
  local verb=$1 name=$2 uuid code q=''
  uuid=$(app_uuid "$name")
  [ -n "$uuid" ] || fail "no '$name' in the Coolify service: paste deploy/coolify/docker-compose.yml into it first"
  if [ "$verb" = start ]; then q='?latest=true'; fi
  code=$(coolify POST "/services/$SERVICE/applications/$uuid/$verb$q")
  case "$code" in 2*) summary "$verb $name (coolify: $(said))" ;; *) fail "$verb $name answered $code: $(said)" ;; esac
}

# the public API's view of itself; empty fields when it cannot be read. A query string the API ignores keeps
# Cloudflare's copy out of the way (the API's own cache is at most 10 s old).
read_lag() {
  local body
  body=$(curl -s -m 10 "$API/lag?rollout=$(date +%s%N)" || true)
  if ! echo "$body" | jq -e '.now' >/dev/null 2>&1; then LAG_OK=0; LIVE_SLOT=''; LIVE_ID=''; API_SRC=''; return; fi
  LAG_OK=1
  LIVE_SLOT=$(echo "$body" | jq -r '.slot // empty')
  LIVE_ID=$(echo "$body" | jq -r '.indexing // empty')
  API_SRC=$(echo "$body" | jq -r '.source // empty')
}
site_src() { curl -s -m 10 "$SITE/api/build" | jq -r '.source // empty' 2>/dev/null || true; }

[ -n "${TOKEN:-}" ] || fail "COOLIFY_TOKEN is not set"
[[ "$INDEXING" =~ ^[0-9a-f]{12}$ ]] || fail "not an indexing id: $INDEXING"

# 0. the compose file (before the container list: a new service only appears once Coolify has parsed the new copy)
COMPOSE_FILE=${COMPOSE_FILE:-deploy/coolify/docker-compose.yml}
compose_changed=0
trimmed() { sed -e 's/[[:space:]]*$//'; }
sync_compose() {
  local code body
  [ -f "$COMPOSE_FILE" ] || { summary "compose: $COMPOSE_FILE not checked out, left as it is"; return 0; }
  code=$(coolify GET "/services/$SERVICE")
  case "$code" in 2*) ;; *) echo "::warning::reading the service answered $code: $(said); compose left as it is"; return 0 ;; esac
  # the stored copy is compared line by line, trailing spaces aside (a paste can drop or add them)
  if [ "$(jq -r '.docker_compose_raw // ""' "$TMP/body" | trimmed)" = "$(trimmed < "$COMPOSE_FILE")" ]; then
    summary "compose: the Coolify service already has this $COMPOSE_FILE"
    return 0
  fi
  body=$(jq -nc --arg c "$(base64 < "$COMPOSE_FILE" | tr -d '\n')" '{docker_compose_raw: $c}')
  code=$(coolify PATCH "/services/$SERVICE" "$body")
  case "$code" in
    2*) compose_changed=1; summary "compose: wrote $COMPOSE_FILE to the Coolify service (coolify: $(said))" ;;
    401|403) echo "::warning::the token may not update the service's compose ($code: $(said)): give COOLIFY_TOKEN team-admin rights, or paste $COMPOSE_FILE into the service by hand once; the rollout goes on with Coolify's copy" ;;
    *) echo "::warning::writing the compose answered $code: $(said); the rollout goes on with Coolify's copy" ;;
  esac
}
sync_compose

# the compose services of the Coolify service: "name uuid status" per line
code=$(coolify GET "/services/$SERVICE/applications")
case "$code" in
  2*) jq -r '.[] | "\(.name) \(.uuid) \(.status // "unknown")"' "$TMP/body" > "$TMP/apps" ;;
  401|403) fail "the token cannot read the service (needs read, write and deploy): $(said)" ;;
  *) fail "listing the service's containers answered $code: $(said)" ;;
esac
for n in api indexer-blue indexer-green; do
  [ -n "$(app_uuid "$n")" ] || fail "no '$n' in the Coolify service: paste deploy/coolify/docker-compose.yml into it first (deploy/coolify/README.md, 'Geçiş')"
done

fresh=0
read_lag
if [ "$LAG_OK" != 1 ]; then
  # Without /lag the live slot cannot be told, so a running slot is never touched. The API itself is safe to (re)deploy:
  # it never indexes, and it only creates ballast_live when that is missing. With no slot running at all (an emptied
  # database on the move to another chain: docs/MAINNET.md §6, adım 1) there is nothing to protect: blue is started on
  # this release's index and the api waits for its first backfill; web and xbot are started below whatever their hash.
  if [[ "$(app_status indexer-blue)" != running* ]] && [[ "$(app_status indexer-green)" != running* ]]; then
    fresh=1
    summary "$API/lag does not answer and no indexer slot runs: starting indexer-blue on idx-$INDEXING (fresh database)"
    set_env INDEXER_BLUE_TAG "idx-$INDEXING"
    set_env INDEXER_BLUE_ON 1
    set_env INDEXER_GREEN_ON 0
    app start indexer-blue
  else
    summary "$API/lag does not answer: deploying the api and waiting for it (no slot is touched meanwhile)"
  fi
  app start api
  deadline=$((SECONDS + SWITCH_TIMEOUT_MIN * 60))
  until read_lag; [ "$LAG_OK" = 1 ]; do
    [ $SECONDS -lt $deadline ] || fail "$API/lag still does not answer after $SWITCH_TIMEOUT_MIN min; check the api and the indexer slots in Coolify"
    sleep "$POLL_S"
  done
fi
other() { if [ "$1" = blue ]; then echo green; else echo blue; fi; }
up() { echo "$1" | tr '[:lower:]' '[:upper:]'; }

if [ -z "$LIVE_SLOT" ]; then
  mode=first; target=blue; old=''
elif [ "$LIVE_ID" != "$INDEXING" ]; then
  mode=switch; target=$(other "$LIVE_SLOT"); old=$LIVE_SLOT
else
  mode=same; target=$LIVE_SLOT; old=''
fi
summary "indexer: live slot ${LIVE_SLOT:-none} (indexing ${LIVE_ID:-none}), this release indexing $INDEXING: $mode"

api_changed=0; [ "$API_SRC" = "$INDEXER_HASH" ] || api_changed=1

if [ "$mode" = same ]; then
  # the same indexing id: nothing the slot runs has changed (the id covers its handlers, schema, config, SDK,
  # dependencies, Dockerfile and entry script; scripts/indexing-id.sh), so the live slot is left alone and keeps
  # indexing without a pause. Only the api container takes a new image below.
  summary "indexer-$target keeps running (same indexing id)"
else
  set_env "INDEXER_$(up "$target")_TAG" "idx-$INDEXING"
  set_env "INDEXER_$(up "$target")_ON" 1
  app start "indexer-$target"
  if [ "$mode" = first ]; then
    # the API must be the new one to report slots at all; it serves the old index's data until blue takes over
    app start api
    api_changed=0
  fi
  deadline=$((SECONDS + SWITCH_TIMEOUT_MIN * 60))
  while :; do
    read_lag
    if [ "$LIVE_SLOT" = "$target" ] && [ "$LIVE_ID" = "$INDEXING" ]; then break; fi
    if [ $SECONDS -ge $deadline ]; then
      fail "indexer-$target did not take over within $SWITCH_TIMEOUT_MIN min (API reports slot ${LIVE_SLOT:-none}, indexing ${LIVE_ID:-none}); the live slot was left as it was, indexer-$target keeps indexing (its logs in Coolify; the next run picks it up)"
    fi
    echo "waiting for indexer-$target to catch up and take over ($(( (deadline - SECONDS) / 60 )) min left)"
    sleep "$POLL_S"
  done
  summary "indexer-$target is live (indexing $INDEXING)"
  if [ -n "$old" ]; then
    # off first, then stopped: a full restart of the service now starts the old slot idle, not indexing
    set_env "INDEXER_$(up "$old")_ON" 0
    app stop "indexer-$old"
  fi
fi

# the rest, one container each, only what changed (a new compose copy counts as a change for api, web and xbot:
# compose only recreates the ones whose definition differs)
if [ "$api_changed" = 1 ] || [ "$compose_changed" = 1 ]; then app start api; fi
wsrc=$(site_src)
if [ "$fresh" = 1 ] || [ "$compose_changed" = 1 ] || [ "$wsrc" != "$WEB_HASH" ]; then app start web; fi
if [ "$fresh" = 1 ] || [ "$compose_changed" = 1 ] || [ "${XBOT_BUILT:-false}" = true ]; then app start xbot; fi
# the keeper only when it runs: naming a profiled service would start it even with its profile off
if [ "${KEEPER_BUILT:-false}" = true ] && [[ "$(app_status keeper)" == running* ]]; then app start keeper; fi

# the new images must serve: the API and the site report the source hash they were built from
for i in $(seq 1 30); do
  read_lag
  wsrc=$(site_src)
  if [ "$API_SRC" = "$INDEXER_HASH" ] && [ "$wsrc" = "$WEB_HASH" ]; then
    summary "live after ~$((i * 10))s: api src-$API_SRC, site src-$wsrc, indexer slot $LIVE_SLOT (indexing $LIVE_ID)"
    exit 0
  fi
  sleep 10
done
fail "not live after 5 minutes (api ${API_SRC:-none}, site ${wsrc:-none}); check the service in Coolify"
