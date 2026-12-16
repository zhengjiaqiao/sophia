#!/bin/bash
# MCP 发现（#695）的本机走查数据：用本机生成的测试密钥签一份榜单快照与官方索引，起一个本机地址，
# 调试版的应用经 SOPHIA_MCP_DATA_URL / SOPHIA_MCP_DATA_PUBKEY 去取它（正式版不认这两个变量，只认 COS 与 GitHub）。
# 不碰正式的签名私钥，也不往 COS / GitHub 写东西。
#
# 用法（在仓库任意位置）：
#   scripts/qa/mcp-board-qa.sh prepare [--week]   取原文（缺才取；官方 Registry 全量约 7 分钟）→ 生成、签名。
#                                                 --week 另造一份 7 天前的存档（每个仓库少 3%），让首屏出 `近一周热门`
#   scripts/qa/mcp-board-qa.sh serve              在 127.0.0.1:47391 上放出来（前台跑，Ctrl-C 停）
#   scripts/qa/mcp-board-qa.sh env                打印给 dev-home.sh 的两个环境变量
#   scripts/qa/mcp-board-qa.sh break              把签名换成另一把密钥签的（走查「验签不过用缓存 / 随包」）
# 走查：另开一个终端 `eval "$(scripts/qa/mcp-board-qa.sh env)" && scripts/qa/dev-home.sh start`
set -euo pipefail

REPO=$(cd "$(dirname "$0")/../.." && pwd)
WORK="${SOPHIA_MCP_QA_DIR:-/private/tmp/sophia-mcp-qa}"
RAW="$WORK/raw"
OUT="$WORK/out"
KEYS="$WORK/keys"
PORT=47391

die() { echo "$*" >&2; exit 1; }

keypair() { # keypair <名字>：没有就生成一对没有密码的测试密钥
  local key="$KEYS/$1.key"
  if [ ! -f "$key" ]; then
    mkdir -p "$KEYS"
    (cd "$REPO" && npx tauri signer generate --ci -p "" -w "$key" >/dev/null)
  fi
  echo "$key"
}

sign_with() { # sign_with <私钥>：给两份发布物签名
  local f
  for f in "$OUT/mcp-board.json" "$OUT/mcp-index.json.zst"; do
    rm -f "$f.sig"
    (cd "$REPO" && TAURI_SIGNING_PRIVATE_KEY_PASSWORD="" npx tauri signer sign -f "$1" "$f" >/dev/null)
    [ -s "$f.sig" ] || die "签名没写出来：$f.sig"
  done
}

prepare() {
  local week=0
  [ "${1:-}" = "--week" ] && week=1
  command -v zstd >/dev/null || die "要 zstd（brew install zstd）"
  mkdir -p "$RAW" "$OUT"
  [ -s "$RAW/github.json" ] || node "$REPO/scripts/mcp-board-fetch.mjs" github "$RAW/github.json"
  [ -s "$RAW/official.json" ] || node "$REPO/scripts/mcp-board-fetch.mjs" official "$RAW/official.json"
  (cd "$REPO" && cargo build -q -p sophia-core --bin mcp-board)
  local bin="$REPO/target/debug/mcp-board" today stars
  today=$(date -u +%F)
  stars="$WORK/stars"
  rm -rf "$stars" "${OUT:?}"/*
  mkdir -p "$stars"
  "$bin" board --github "$RAW/github.json" --stars-dir "$stars" --today "$today" --out "$OUT"
  if [ "$week" = 1 ]; then
    # 7 天前的存档：每个仓库的 star 少 3%（至少 1），这样每个仓库近一周都有新增
    local before
    before=$(date -u -v-7d +%F)
    node -e '
      const [src, dst, date] = process.argv.slice(1);
      const day = JSON.parse(require("fs").readFileSync(src, "utf8"));
      const stars = Object.fromEntries(Object.entries(day.stars).map(([k, v]) => [k, Math.max(0, v - Math.max(1, Math.round(v * 0.03)))]));
      require("fs").writeFileSync(dst, JSON.stringify({ ...day, date, stars }));
    ' "$OUT/mcp-stars-$today.json" "$stars/mcp-stars-$before.json" "$before"
    "$bin" board --github "$RAW/github.json" --stars-dir "$stars" --today "$today" --out "$OUT"
  fi
  "$bin" index --official "$RAW/official.json" --out "$OUT"
  zstd -19 -q -f "$OUT/mcp-index.json" -o "$OUT/mcp-index.json.zst"
  rm "$OUT/mcp-index.json"
  sign_with "$(keypair test)"
  ls -l "$OUT"
}

serve() {
  [ -s "$OUT/mcp-board.json.sig" ] || die "先 prepare"
  echo "放在 http://127.0.0.1:$PORT/ （Ctrl-C 停）"
  cd "$OUT" && exec python3 -m http.server "$PORT" --bind 127.0.0.1
}

env_lines() {
  local key
  key=$(keypair test)
  echo "export SOPHIA_MCP_DATA_URL=http://127.0.0.1:$PORT/"
  echo "export SOPHIA_MCP_DATA_PUBKEY=$(cat "$key.pub")"
}

case "${1:-}" in
  prepare) prepare "${2:-}" ;;
  serve) serve ;;
  env) env_lines ;;
  break) sign_with "$(keypair other)"; echo "已换成另一把密钥的签名：应用验签不过，应照用缓存或随包那份" ;;
  *) sed -n '2,13p' "$0"; exit 1 ;;
esac
