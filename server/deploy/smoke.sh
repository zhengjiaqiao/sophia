#!/usr/bin/env bash
# 冒烟：每日上报、事件、截图 + 反馈、统计页口令、各接口状态码。用法：deploy/smoke.sh <基址> [管理口令]
# 例：deploy/smoke.sh https://api-test.sophiakit.com "$(security find-generic-password -s sophia-api-admin-test -w)"
# 会往库里写几条测试行（安装 ID 与反馈文字带 smoke 字样）；线上跑完记得删掉（server/README.md）
set -euo pipefail
base=${1:?usage: smoke.sh <base-url> [admin-token]}
token=${2:-}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
ok=1
check() { # 名字 期望状态 实际状态
  if [ "$2" = "$3" ]; then echo "ok   $1 ($3)"; else echo "FAIL $1: want $2, got $3"; ok=0; fi
}
post() { curl -s -o "$tmp/out" -w '%{http_code}' -X POST "$@"; }

id=$(uuidgen | tr 'A-Z' 'a-z')
printf '{"installId":"%s","day":"%s","version":"0.0.0-smoke","os":"smoke","arch":"smoke","counts":{"self":{},"external":{}}}' \
  "$id" "$(date -u +%F)" > "$tmp/daily.json"
check "daily" 200 "$(post -H 'content-type: application/json' --data @"$tmp/daily.json" "$base/v1/daily")"
printf '{"installId":"%s","version":"0.0.0-smoke","os":"smoke","signature":"smoke","body":"smoke"}' "$id" > "$tmp/event.json"
check "event" 202 "$(post -H 'content-type: application/json' --data @"$tmp/event.json" "$base/v1/event")"

printf '\xff\xd8\xff\xe0smoke\xff\xd9' | base64 | tr -d '\n' > "$tmp/shot.b64"
check "shot" 200 "$(post -H 'content-type: text/plain' --data-binary @"$tmp/shot.b64" "$base/v1/shot")"
shot=$(sed -E 's/.*"id":"([0-9a-f]+)".*/\1/' "$tmp/out")
fid=$(uuidgen | tr -d - | tr 'A-Z' 'a-z')
printf '{"id":"%s","text":"smoke test","shots":["%s"],"installId":"%s","diagnostics":"","version":"0.0.0-smoke","os":"smoke","arch":"smoke"}' \
  "$fid" "$shot" "$id" > "$tmp/fb.json"
check "feedback" 200 "$(post -H 'content-type: application/json' --data @"$tmp/fb.json" "$base/v1/feedback")"
check "feedback retry is idempotent" 200 "$(post -H 'content-type: application/json' --data @"$tmp/fb.json" "$base/v1/feedback")"

check "GET ingest is 405" 405 "$(curl -s -o /dev/null -w '%{http_code}' "$base/v1/daily")"
check "unknown path is 404" 404 "$(curl -s -o /dev/null -w '%{http_code}' "$base/nope")"
check "backslash path is 404" 404 "$(curl -s --path-as-is -o /dev/null -w '%{http_code}' "$base/v1/..\\admin")"
check "backslash path outside /v1/ is 404" 404 "$(curl -s --path-as-is -o /dev/null -w '%{http_code}' "$base/v1\\..\\admin")"
case "$base" in https://*)
  curl -sI -o "$tmp/head" "$base/nope" || true
  grep -qi '^strict-transport-security: max-age=' "$tmp/head" && echo "ok   HSTS" || { echo "FAIL no HSTS header"; ok=0; } ;;
esac
check "bad json is 400" 400 "$(post -H 'content-type: application/json' --data 'x' "$base/v1/daily")"
check "admin without token is 401" 401 "$(curl -s -o /dev/null -w '%{http_code}' "$base/admin")"
if [ -n "$token" ]; then
  check "admin with token" 200 "$(curl -s -o "$tmp/admin.html" -w '%{http_code}' -H "authorization: Bearer $token" "$base/admin")"
  grep -q "smoke test" "$tmp/admin.html" && echo "ok   admin lists the feedback" || { echo "FAIL admin does not list the feedback"; ok=0; }
  check "admin shot" 200 "$(curl -s -o /dev/null -w '%{http_code}' -H "authorization: Bearer $token" "$base/admin/shot/$shot")"
fi
[ "$ok" = 1 ] && echo "smoke: all ok" || { echo "smoke: failures"; exit 1; }
