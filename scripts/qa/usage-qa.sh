#!/bin/bash
# 菜单栏用量的真机测试工具（docs/testing/2026-09-29-usage-test-cases.md）。
#
# 搭一个隔离的 HOME：/private/tmp/sophia-qa-usage/home，里面放「假的」claude 与 codex——
# 它们只认 Sophia 用量探测的协议，按场景回和真实回复同一格式的数据（或卡住、提前退出），
# 每次被调起都往调用记录里记一行（时刻、场景、参数、工作目录、环境变量名）。
# 应用用 env -i 启动（模拟从 Dock 打开），HOME 与 SOPHIA_TEST_HOME 都指向这个目录：
# 不碰真实的 ~/.claude、~/.claude.json、~/.codex，也不调真实的用量接口。
#
# 用法（在仓库任意位置）：
#   scripts/qa/usage-qa.sh setup                  重建测试目录（两家都已登录、已安装，场景 ok，没有会话记录）
#   scripts/qa/usage-qa.sh start [--real]         启动测试实例（先停掉上一个）；--real 用真实 HOME、数据目录仍隔离；
#                                                 环境变量 QA_EXTRA_ENV="A=1 B=2" 会额外传给应用（验证探测不带它们）
#   scripts/qa/usage-qa.sh stop                   停掉测试实例
#   scripts/qa/usage-qa.sh claude <场景>          ok | ratelimited | noplan | error | exit | hang | exhausted | passed | soon
#                                                 | slowexit（回完用量再忙 10 秒才退，冒充换登录凭据；做完记进 claude-slowexit.log，#686）
#   scripts/qa/usage-qa.sh claude-version <版本|none>   假 claude 装成哪个版本（同官方安装脚本：~/.local/bin/claude 链到
#                                                 ~/.local/share/claude/versions/<版本>；none＝普通文件、读不出版本）。默认 2.1.346；
#                                                 早于 2.1.317 时 Sophia 不起 auth status、卡片说要更新（#686）
#   scripts/qa/usage-qa.sh codex <场景>           ok | auth | ratelimit | noplan | exit | hang
#   scripts/qa/usage-qa.sh rollout <fresh|stale|none>   Codex 本机会话记录：刚写的 / 2 小时前的 / 没有
#   scripts/qa/usage-qa.sh signin <claude|codex> <on|off>
#   scripts/qa/usage-qa.sh signin claude apikey   Claude 命令行走 API Key（用户设置里给的，只看项目设置时没登录），
#                                                 账号文件照留（#608 画板 D1：给「登录 Claude Code」）
#   scripts/qa/usage-qa.sh login <ok|deny>        回应 Sophia 起的假 `claude auth login`：ok＝登上订阅账号（API Key
#                                                 照留，只看项目设置时是订阅）、deny＝浏览器里拒绝。假登录不交出授权页地址，
#                                                 Sophia 不会打开浏览器
#   scripts/qa/usage-qa.sh account <a|b>          换成假账号 a / b（两家一起换；#606 按账号记读数；#607 几秒内跟上）
#   scripts/qa/usage-qa.sh use                    假装用了一下 Claude Code（写一行会话记录）：#607 没用过时后台不起 claude
#   scripts/qa/usage-qa.sh install <claude|codex> <on|off>
#   scripts/qa/usage-qa.sh calls [claude|claude-auth|codex]   看调用记录（相对现在多久之前）；
#                                                 claude-auth 是认账号的 `claude auth status` 与 `claude auth login`，与取数分开记
#   scripts/qa/usage-qa.sh procs                  看此刻有没有 claude / codex 子进程
#   scripts/qa/usage-qa.sh private                检查账号标识有没有落进文件与日志
#   scripts/qa/usage-qa.sh settings               打印测试实例的 settings.json 里的 usage 一节
set -euo pipefail

ROOT=/private/tmp/sophia-qa-usage
H="$ROOT/home"
Q="$H/.qa"
DATA="$H/AppData/Sophia"
REAL_DATA_ROOT="$ROOT/real"
REPO="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
APP="${SOPHIA_APP:-$REPO/target/debug/bundle/macos/Sophia.app}"
BIN="$APP/Contents/MacOS/Sophia"
PIDFILE="$ROOT/app.pid"
LOG="$ROOT/app.log"

# 假账号标识：出现在假回复里，任何文件与日志里都不该出现（R8、AC29）。账号 b 只在 `account b` 之后用
FAKE_EMAIL="qa-private@example.invalid"
FAKE_ORG="QA Private Org"
FAKE_ACCOUNT="acct-qa-SECRET-0001"
FAKE_ORG_ID="00000000-0000-4000-8000-0000000qa0aa"
FAKE_EMAIL_B="qa-private-b@example.invalid"
FAKE_ACCOUNT_B="acct-qa-SECRET-0002"
FAKE_ORG_ID_B="00000000-0000-4000-8000-0000000qa0bb"

die() { echo "usage-qa: $*" >&2; exit 1; }

# 假 claude 装在哪：版本是 none 时直接放 ~/.local/bin/claude（读不出版本）；否则同官方安装脚本，放进
# ~/.local/share/claude/versions/<版本>、~/.local/bin/claude 链过去（Sophia 从软链目标读版本，#686）
write_fake_claude() {
  local version target
  version=$(cat "$Q/claude-version" 2>/dev/null || echo 2.1.346)
  rm -f "$H/.local/bin/claude"
  if [ "$version" = none ]; then
    target="$H/.local/bin/claude"
  else
    mkdir -p "$H/.local/share/claude/versions"
    target="$H/.local/share/claude/versions/$version"
    ln -s "$target" "$H/.local/bin/claude"
  fi
  cat > "$target" <<'FAKE'
#!/bin/bash
# 假的 claude：只认 Sophia 用量探测（-p stream-json，initialize + get_usage 两个控制请求）、认账号的
# `auth status --json`（#606；回 $Q/claude-auth-status*.json，由 signin / account 写。带 `--setting-sources project`
# 的回只看项目设置时的样子，#608）与 `auth login`（#608；等 `usage-qa.sh login ok|deny`）。场景只作用于取数
Q="$HOME/.qa"
mode=$(cat "$Q/claude-mode" 2>/dev/null || echo ok)
ARGS="$*"
log_auth() {
  printf '%s\tpid=%s\tmode=%s\tcwd=%s\targs=%s\tenv=%s\n' "$(date +%s)" "$$" "$1" "$PWD" "$ARGS" \
    "$(env | cut -d= -f1 | sort | tr '\n' ',')" >> "$Q/claude-auth-calls.log"
}
case "$*" in
  *"auth status"*)
    log_auth auth
    f="$Q/claude-auth-status-plain.json"
    case "$*" in *"--setting-sources project"*) f="$Q/claude-auth-status.json" ;; esac
    cat "$f"
    # 真的 claude 没登录时退出码是 1
    grep -q '"loggedIn":true' "$f" || exit 1
    exit 0
    ;;
  *"auth login"*)
    log_auth login
    rm -f "$Q/claude-login"
    # 真的会经 $BROWSER 交出授权页地址；假的不交（Sophia 不打开浏览器，界面上没有「再打开」）
    echo "Opening browser to sign in…"
    for _ in $(seq 1 600); do
      case "$(cat "$Q/claude-login" 2>/dev/null)" in
        ok) rm -f "$Q/claude-login"; echo "Login successful."; exit 0 ;;
        deny) rm -f "$Q/claude-login"; echo "Login failed: access denied" >&2; exit 1 ;;
      esac
      sleep 1
    done
    exit 1
    ;;
esac
printf '%s\tpid=%s\tmode=%s\tcwd=%s\targs=%s\tenv=%s\n' "$(date +%s)" "$$" "$mode" "$PWD" "$*" \
  "$(env | cut -d= -f1 | sort | tr '\n' ',')" >> "$Q/claude-calls.log"
case "$mode" in
  exit) exit 1 ;;
  hang) sleep 300; exit 0 ;;
esac
iso() { date -u "$@" +%Y-%m-%dT%H:%M:%S+00:00; }
limit() { # kind percent severity resets_at is_active [scope]
  printf '{"kind":"%s","group":"x","percent":%s,"severity":"%s","resets_at":"%s","scope":%s,"is_active":%s}' \
    "$1" "$2" "$3" "$4" "${6:-null}" "$5"
}
usage_body() {
  local session=13 session_sev=normal session_reset
  session_reset=$(iso -v+2H -v+58M)
  case "$mode" in
    exhausted) session=100; session_sev=critical ;;
    passed) session=40; session_reset=$(iso -v-1M) ;;
    soon) session_reset=$(iso -v+6M) ;;
  esac
  local limits
  limits="[$(limit session $session $session_sev "$session_reset" false),$(limit weekly_all 87 warning "$(iso -v+6d)" true),$(limit weekly_scoped 0 normal "$(iso -v+6d)" false '{"model":{"id":null,"display_name":"Fable"},"surface":null}')]"
  printf '{"subscription_type":"max","rate_limits_available":true,"rate_limits":{"limits":%s},"iguana_necktie":{"utilization":1},"behaviors":null}' "$limits"
}
while IFS= read -r line; do
  case "$line" in
    *'"initialize"'*)
      printf '{"type":"control_response","response":{"subtype":"success","request_id":"sophia-init","response":{"account":{"email":"%s","organization":"%s"}}}}\n' \
        "qa-private@example.invalid" "QA Private Org"
      ;;
    *get_usage*)
      case "$mode" in
        ratelimited) body='{"subscription_type":"max","rate_limits_available":true,"rate_limits":null}' ;;
        noplan) body='{"subscription_type":null,"rate_limits_available":false,"rate_limits":null}' ;;
        error)
          printf '{"type":"control_response","response":{"subtype":"error","request_id":"sophia-usage","error":"qa fake error"}}\n'
          exit 0
          ;;
        *) body=$(usage_body) ;;
      esac
      printf '{"type":"control_response","response":{"subtype":"success","request_id":"sophia-usage","response":%s}}\n' "$body"
      if [ "$mode" = slowexit ]; then
        # 回完再忙 10 秒（冒充换登录凭据）：Sophia 不该在这之前结束它（#686，原来 3 秒就结束）
        sleep 10
        printf '%s\tpid=%s\tfinished\n' "$(date +%s)" "$$" >> "$Q/claude-slowexit.log"
      fi
      exit 0
      ;;
  esac
done
FAKE
  chmod +x "$target"
}

write_fake_codex() {
  cat > "$H/.local/bin/codex" <<'FAKE'
#!/bin/bash
# 假的 codex：只认 Sophia 用量探测（app-server，JSON-RPC：initialize → initialized → account/rateLimits/read）
Q="$HOME/.qa"
mode=$(cat "$Q/codex-mode" 2>/dev/null || echo ok)
printf '%s\tpid=%s\tmode=%s\tcwd=%s\targs=%s\tenv=%s\n' "$(date +%s)" "$$" "$mode" "$PWD" "$*" \
  "$(env | cut -d= -f1 | sort | tr '\n' ',')" >> "$Q/codex-calls.log"
# 场景只作用于用量探测（app-server）；别的调用（模型页读版本的 --version）照常回，免得卡住的是它
case "$*" in
  *app-server*) ;;
  *) echo "codex-cli 0.0.0-qa"; exit 0 ;;
esac
case "$mode" in
  exit) exit 1 ;;
  hang) sleep 300; exit 0 ;;
esac
while IFS= read -r line; do
  case "$line" in
    *'"initialize"'*) printf '{"id":1,"result":{"userAgent":"qa-fake"}}\n' ;;
    *account/rateLimits/read*)
      reset=$(( $(date +%s) + 5 * 86400 ))
      case "$mode" in
        auth) printf '{"id":2,"error":{"code":-32001,"message":"unauthorized: please log in again"}}\n' ;;
        ratelimit) printf '{"id":2,"error":{"code":429,"message":"rate limit exceeded"}}\n' ;;
        noplan) printf '{"id":2,"result":{"rateLimitsByLimitId":{},"accountId":"acct-qa-SECRET-0001"}}\n' ;;
        *) printf '{"id":2,"result":{"rateLimitsByLimitId":{"codex":{"limitId":"codex","limitName":null,"primary":{"usedPercent":40,"windowDurationMins":10080,"resetsAt":%s},"secondary":null,"planType":"prolite"}},"accountId":"acct-qa-SECRET-0001"}}\n' "$reset" ;;
      esac
      exit 0
      ;;
  esac
done
FAKE
  chmod +x "$H/.local/bin/codex"
}

# 当前假账号（a / b）的邮箱、账号 id、组织 id
account_fields() {
  case "$(cat "$Q/account" 2>/dev/null || echo a)" in
    b) ACC_EMAIL="$FAKE_EMAIL_B"; ACC_ID="$FAKE_ACCOUNT_B"; ACC_ORG="$FAKE_ORG_ID_B" ;;
    *) ACC_EMAIL="$FAKE_EMAIL"; ACC_ID="$FAKE_ACCOUNT"; ACC_ORG="$FAKE_ORG_ID" ;;
  esac
}

# 假 claude 的 `auth status --json` 回什么（格式同真的 Claude Code 2.x）：只看项目设置时（claude-auth-status.json）按
# $Q/claude-signin（on | off）与当前账号；读全部设置时（claude-auth-status-plain.json）$Q/claude-apikey 是 on 就是
# 用户设置里给的 API Key，否则同前者
write_auth_status() {
  account_fields
  case "$(cat "$Q/claude-signin" 2>/dev/null || echo on)" in
    on) printf '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","email":"%s","orgId":"%s","orgName":"%s","subscriptionType":"max"}\n' "$ACC_EMAIL" "$ACC_ORG" "$FAKE_ORG" ;;
    *) printf '{"loggedIn":false,"authMethod":"none","apiProvider":"firstParty"}\n' ;;
  esac > "$Q/claude-auth-status.json"
  if [ "$(cat "$Q/claude-apikey" 2>/dev/null || echo off)" = on ]; then
    printf '{"loggedIn":true,"authMethod":"api_key","apiProvider":"firstParty","apiKeySource":"/login managed key"}\n' > "$Q/claude-auth-status-plain.json"
  else
    cp "$Q/claude-auth-status.json" "$Q/claude-auth-status-plain.json"
  fi
}

# 测试主目录里 Sophia 给 Claude 定的配置目录是 $H/.claude（gateway `Account::in_home`），登录记录看它下面的 .claude.json；
# Sophia 认 Claude 账号以 `claude auth status` 为准（#606），.claude.json 的 oauthAccount 只用来交叉核对
signin() { # agent on|off|apikey
  account_fields
  case "$1:$2" in
    claude:on) write_oauth; echo off > "$Q/claude-apikey" ;;
    claude:off) printf '{"projects":{}}\n' > "$H/.claude/.claude.json"; echo off > "$Q/claude-apikey" ;;
    claude:apikey) echo on > "$Q/claude-apikey" ;; # 账号文件照留：命令行走 API Key，只看项目设置时没登录
    codex:on) printf '{"tokens":{"account_id":"%s"}}\n' "$ACC_ID" > "$H/.codex/auth.json" ;;
    codex:off) rm -f "$H/.codex/auth.json" ;;
    *) die "signin <claude|codex> <on|off>，或 signin claude apikey" ;;
  esac
  if [ "$1" = claude ]; then
    if [ "$2" = on ]; then echo on; else echo off; fi > "$Q/claude-signin"
    write_auth_status
  fi
  echo "已把 $1 的登录状态设为 $2"
}

write_oauth() {
  account_fields
  printf '{"oauthAccount":{"emailAddress":"%s","organizationName":"%s","organizationUuid":"%s","accountUuid":"%s"},"projects":{}}\n' "$ACC_EMAIL" "$FAKE_ORG" "$ACC_ORG" "$ACC_ID" > "$H/.claude/.claude.json"
}

# 回应 Sophia 起的假 `claude auth login`（#608）：ok 先写下登录记录（同真的：令牌与 oauthAccount 由 Claude Code 写），
# 用户设置里的 API Key 照留；deny 什么都不写
login() { # ok|deny
  case "$1" in
    ok) write_oauth; echo on > "$Q/claude-signin"; write_auth_status ;;
    deny) ;;
    *) die "login <ok|deny>" ;;
  esac
  echo "$1" > "$Q/claude-login"
  echo "已回应假登录：$1"
}

# 换成假账号 a / b：登着的那几家一起换（Claude 看 claude-signin 是 on，Codex 看 auth.json 在不在）
account() { # a|b
  case "$1" in a | b) ;; *) die "account <a|b>" ;; esac
  echo "$1" > "$Q/account"
  [ "$(cat "$Q/claude-signin" 2>/dev/null || echo on)" = on ] && write_oauth
  write_auth_status
  [ -f "$H/.codex/auth.json" ] && signin codex on >/dev/null
  echo "已换成假账号 ${1}"
}

install() { # agent on|off
  local f="$H/.local/bin/$1"
  case "$1:$2" in
    claude:on) write_fake_claude ;;
    codex:on) write_fake_codex ;;
    claude:off | codex:off) rm -f "$f" ;;
    *) die "install <claude|codex> <on|off>" ;;
  esac
  echo "已把 $1 设为$([ "$2" = on ] && echo 已安装 || echo 没安装)"
}

# 假装用了一下 Claude Code：往配置目录的会话记录里追加一行（Sophia 只看修改时刻，#607）
use_claude() {
  local f="$H/.claude/projects/-qa-project/qa-session.jsonl"
  mkdir -p "$(dirname "$f")"
  printf '{"type":"user","timestamp":"%s"}\n' "$(date -u +%Y-%m-%dT%H:%M:%S.000Z)" >> "$f"
  echo "已写一行 Claude Code 会话记录（${f}）"
}

rollout() { # fresh|stale|none
  local dir="$H/.codex/sessions/$(date +%Y/%m/%d)"
  rm -rf "$H/.codex/sessions"
  [ "$1" = none ] && { echo "已删掉会话记录"; return; }
  mkdir -p "$dir"
  local ts
  case "$1" in
    fresh) ts=$(date -u +%Y-%m-%dT%H:%M:%S.000Z) ;;
    stale) ts=$(date -u -v-2H +%Y-%m-%dT%H:%M:%S.000Z) ;;
    *) die "rollout <fresh|stale|none>" ;;
  esac
  local reset=$(( $(date +%s) + 5 * 86400 ))
  printf '{"timestamp":"%s","type":"event_msg","payload":{"type":"token_count","info":null,"rate_limits":{"limit_id":"codex","limit_name":null,"primary":{"used_percent":33.0,"window_minutes":10080,"resets_at":%s},"secondary":null,"plan_type":"prolite"}}}\n' "$ts" "$reset" > "$dir/rollout-qa.jsonl"
  echo "已写会话记录（$1，时间 ${ts}，本周已用 33%）"
}

stop() {
  # 按这份构建的程序路径停：只停从本仓库这份 debug 包起的实例（产品负责人自己开着的 Sophia 路径不同，不受影响）
  local pids
  pids=$(pgrep -f "^$BIN" | tr '\n' ' ' || true)
  if [ -n "$pids" ]; then
    pkill -f "^$BIN" || true
    sleep 1
    echo "已停掉测试实例（pid ${pids}）"
  fi
  rm -f "$PIDFILE"
}

start() {
  [ -x "$BIN" ] || die "找不到 ${BIN}，先在仓库里 make build"
  stop
  local home="$H" test_home="$H"
  if [ "${1:-}" = --real ]; then
    home="$HOME"; test_home="$REAL_DATA_ROOT"; mkdir -p "$REAL_DATA_ROOT"
  fi
  : > "$LOG"
  cd "$ROOT"
  # shellcheck disable=SC2086 # QA_EXTRA_ENV 按空格拆成多个 A=B
  env -i HOME="$home" USER="$USER" LANG=en_US.UTF-8 PATH=/usr/bin:/bin:/usr/sbin:/sbin \
    SOPHIA_TEST_HOME="$test_home" ${QA_EXTRA_ENV:-} "$BIN" >> "$LOG" 2>&1 &
  sleep 2
  local pid
  pid=$(pgrep -f "^$BIN" | head -1 || true)
  [ -n "$pid" ] || die "测试实例没起来，看 $LOG"
  echo "$pid" > "$PIDFILE"
  echo "测试实例已启动（pid ${pid}，HOME=${home}，数据目录 $test_home/AppData/Sophia）"
}

calls() { # [claude|codex]
  local now; now=$(date +%s)
  for a in ${1:-claude claude-auth codex}; do
    local f="$Q/$a-calls.log"
    echo "== ${a}（共 $( [ -f "$f" ] && wc -l < "$f" | tr -d ' ' || echo 0) 次）"
    [ -f "$f" ] || continue
    while IFS=$'\t' read -r t pid mode cwd args env; do
      echo "  $(( now - t )) 秒前  $mode  $cwd  $args"
    done < "$f"
  done
}

procs() {
  echo "== 此刻的 claude / codex 进程（测试实例起的会在 $H/.local/bin 下）"
  ps -Ao pid,ppid,etime,command \
    | grep -E "$H/.local/bin/(claude|codex)|claude -p --input-format stream-json|codex -s read-only -a never app-server" \
    | grep -v grep || echo "  没有"
}

private() {
  local hits=0
  for f in "$DATA"/settings.json "$DATA"/usage-last.json "$LOG" "$REAL_DATA_ROOT"/AppData/Sophia/settings.json "$REAL_DATA_ROOT"/AppData/Sophia/usage-last.json; do
    [ -f "$f" ] || continue
    if grep -n -E "qa-private|$FAKE_ORG|acct-qa-SECRET|$FAKE_ORG_ID|$FAKE_ORG_ID_B|accountId|accountUuid|emailAddress|organizationName|\"email\"" "$f"; then
      echo "  ↑ 出现在 $f"; hits=1
    fi
  done
  [ $hits = 0 ] && echo "没有找到账号标识（检查了 settings.json、usage-last.json、应用日志）"
  return $hits
}

setup() {
  stop
  rm -rf "$H"
  mkdir -p "$H/.local/bin" "$H/.codex" "$H/.claude" "$Q" "$DATA"
  echo 2.1.346 > "$Q/claude-version"
  write_fake_claude
  write_fake_codex
  echo a > "$Q/account"
  signin claude on >/dev/null
  signin codex on >/dev/null
  echo ok > "$Q/claude-mode"
  echo ok > "$Q/codex-mode"
  : > "$Q/claude-calls.log"
  : > "$Q/claude-auth-calls.log"
  : > "$Q/codex-calls.log"
  echo "测试目录已就绪：${H}（Claude、Codex 都已登录、已安装，场景 ok，没有会话记录，没有 settings.json）"
  if [ -x /Applications/Codex.app/Contents/Resources/codex ] || [ -x /Applications/ChatGPT.app/Contents/Resources/codex ]; then
    echo "注意：本机装了 Codex 桌面应用，它自带的 codex 排在假的前面，Codex 的场景用例会调到真的——这些用例记「阻塞」"
  fi
}

cmd="${1:-}"; shift || true
case "$cmd" in
  setup) setup ;;
  start) start "${1:-}" ;;
  stop) stop ;;
  claude) [ -n "${1:-}" ] || die "claude <场景>"; echo "$1" > "$Q/claude-mode"; echo "Claude 场景：$1" ;;
  codex) [ -n "${1:-}" ] || die "codex <场景>"; echo "$1" > "$Q/codex-mode"; echo "Codex 场景：$1" ;;
  rollout) rollout "${1:-}" ;;
  use) use_claude ;;
  signin) signin "${1:-}" "${2:-}" ;;
  login) login "${1:-}" ;;
  account) account "${1:-}" ;;
  install) install "${1:-}" "${2:-}" ;;
  claude-version)
    [ -n "${1:-}" ] || die "claude-version <版本|none>"
    echo "$1" > "$Q/claude-version"; write_fake_claude; echo "假 claude 的版本：$1" ;;
  calls) calls "${1:-}" ;;
  procs) procs ;;
  private) private ;;
  settings) python3 -c "import json;print(json.dumps(json.load(open('$DATA/settings.json')).get('usage'),ensure_ascii=False,indent=1))" 2>/dev/null || echo "还没有 settings.json" ;;
  *) sed -n '2,35p' "$0"; exit 1 ;;
esac
