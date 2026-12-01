#!/usr/bin/env bash
set -euo pipefail

# Exercise the extracted FPK payload as an unprivileged user on fnOS.
[[ $# == 1 && $(id -u) != 0 ]] || {
  echo "Usage (non-root): $0 <extracted-fpk-directory>" >&2
  exit 2
}
package=$(cd "$1" && pwd)
data=$(mktemp -d)
export TRIM_APPDEST="$package/app"
export TRIM_PKGVAR="$data"
export TRIM_TEMP_LOGFILE="$data/error"
export LISTEN_ADDR=127.0.0.1
export AFFINE_SERVER_PORT=13011
export AFFINE_FNOS_REDIS_PORT=16380
url="http://127.0.0.1:$AFFINE_SERVER_PORT"
main="$package/cmd/main"
pg="$TRIM_APPDEST/runtime/pg/usr/lib/postgresql/16/bin"

cleanup() {
  local result=$?
  if (( result )); then
    tail -n 25 "$data"/logs/*.log "$TRIM_TEMP_LOGFILE" >&2 || true
  fi
  if "$main" stop; then
    rm -rf -- "$data"
  fi
}
trap cleanup EXIT

assert_stopped() {
  local status=0
  "$main" status || status=$?
  [[ $status == 3 ]]
  if curl -fsS --max-time 2 "$url/info" >/dev/null 2>&1; then
    echo 'AFFiNE still answers HTTP after stop' >&2
    return 1
  fi
  [[ ! -S "$data/run/.s.PGSQL.5432" ]]
  [[ ! -e "$data/run/redis.pid" ]]
}

assert_stopped
if wizard_external_url="$url/path?ignored=1" "$main" configure; then
  echo 'The configuration hook accepted a URL with a path and query' >&2
  exit 1
fi
wizard_external_url="$url/" "$package/cmd/install_callback"
config="$data/.affine/config/config.json"
config_before=$(sha256sum "$config")
TRIM_APP_STATUS=UPGRADE TRIM_OLD_APPVER=2026.11.30-907 wizard_external_url= \
  "$package/cmd/install_callback"
[[ $(sha256sum "$config") == "$config_before" ]]
if wizard_external_url= "$package/cmd/config_callback"; then
  echo 'The settings hook accepted an empty URL' >&2
  exit 1
fi
[[ $(sha256sum "$config") == "$config_before" ]]
"$main" start
"$main" status
info=$(curl -fsS "$url/info")
[[ $info == *'AFFiNE'* && $info == *'"type":"selfhosted"'* ]]
headers=$(curl -fsS -D - -o /dev/null -H "Origin: $url" \
  "$url/socket.io/?EIO=4&transport=polling")
if ! printf '%s\n' "$headers" | tr -d '\r' | grep -Fxi "Access-Control-Allow-Origin: $url"; then
  echo 'The configured browser origin was not accepted for Socket.IO' >&2
  exit 1
fi
html=$(curl -fsSL "$url/")
[[ $html == *'/admin/js/'* ]]
admin=$(curl -fsS -H 'Content-Type: application/json' \
  --data '{"email":"fpk-smoke@example.test","password":"Smoke-test-2026!"}' \
  "$url/api/setup/create-admin-user")
[[ $admin == *'"email":"fpk-smoke@example.test"'* ]]
html=$(curl -fsS "$url/")
[[ $html == *'<html'* ]]
key_before=$(sha256sum "$data/.affine/config/private.key")
query() {
  LD_LIBRARY_PATH="$TRIM_APPDEST/runtime/pg/deps" "$pg/psql" -X -v ON_ERROR_STOP=1 -h "$data/run" -U affine -d affine -Atc "$1"
}
[[ $(query "SELECT count(*) FROM pg_extension WHERE extname IN ('vector','pgcrypto')") == 2 ]]
query "CREATE TABLE fnos_smoke (value text); INSERT INTO fnos_smoke VALUES ('persisted');"
"$main" start
"$main" stop
assert_stopped
"$main" start
"$main" status
[[ $(sha256sum "$data/.affine/config/private.key") == "$key_before" ]]
[[ $(query 'SELECT value FROM fnos_smoke') == persisted ]]
[[ $(query "SELECT count(*) FROM users WHERE email = 'fpk-smoke@example.test'") == 1 ]]
"$main" stop
assert_stopped
echo "PASS: native start, admin setup, Web UI, extensions, repeat start, stop, and data after restart"
