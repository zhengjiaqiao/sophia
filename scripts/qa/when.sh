#!/bin/bash
# 等某个路径出现就立刻执行命令（docs/testing/2026-10-05-computer-use.md 第 7 条）：「操作后、撤销前在终端改文件」
# 这类步骤放到后台跑，不等下一轮工具调用。每 50ms 看一次；软链接（含失效的）出现也算。
#
# 用法：
#   scripts/qa/when.sh <路径> -- <命令> [参数…]
#   WHEN_TIMEOUT=秒数（默认 60）：到点还没出现就退出 124，命令不执行
# 例：scripts/qa/when.sh "$S/held" -- touch "$H/.claude/skills/docx/extra.md" &
set -euo pipefail

usage() { sed -n '5,8p' "$0" >&2; exit 2; }

[ $# -ge 3 ] && [ "$2" = "--" ] || usage
target=$1
shift 2

timeout=${WHEN_TIMEOUT:-60}
# 50ms 一轮
rounds=$((timeout * 20))
for ((i = 0; i < rounds; i++)); do
  if [ -e "$target" ] || [ -L "$target" ]; then
    exec "$@"
  fi
  sleep 0.05
done
echo "when.sh：${timeout} 秒内没等到 $target" >&2
exit 124
