# 真机复测的约定（docs/testing/2026-10-09-acceptance/R3-retest.md「约定」）：在终端里 source 一次，变量与函数就都在了。
# 测试主目录是 make-fixture.sh 搭的 /private/tmp/sophia-qa/home。
#
# 用法（bash 或 zsh，在仓库任意位置）：
#   source scripts/qa/qa-env.sh
#   rebuild                    停实例、重建夹具（make-fixture.sh 会清空整个测试主目录）
#   start                      在测试主目录上启动（先 make build）
#   mkskill <目录>             造一个最小的 skill（name 取目录名，description: QA only.）
#   symparent                  让 $H/.claude 变成指向更深一层的软链接（R5「软链接父目录」）
# 等文件出现就动手见同目录的 when.sh。
# 不 set -e：这份文件会被 source 进交互 shell

_qa_src="${BASH_SOURCE[0]:-$0}"
QA_REPO=$(cd "$(dirname "$_qa_src")/../.." && pwd)
unset _qa_src

H=/private/tmp/sophia-qa/home
P=$H/Projects
S=$H/AppData/Sophia
export H P S

mkskill() {
  [ -n "${1:-}" ] || { echo "用法：mkskill <目录>" >&2; return 1; }
  mkdir -p "$1" && printf -- '---\nname: %s\ndescription: QA only.\n---\n' "$(basename "$1")" > "$1/SKILL.md"
}

symparent() {
  # 已经是软链接时不再挪：重跑一次不会把它挪进自己里面
  [ -L "$H/.claude" ] && { echo "$H/.claude 已经是软链接" >&2; return 1; }
  mkdir -p "$H/dotfiles/sub" && mv "$H/.claude" "$H/dotfiles/sub/claude" && ln -s "$H/dotfiles/sub/claude" "$H/.claude"
}

rebuild() {
  "$QA_REPO/scripts/qa/dev-home.sh" stop && "$QA_REPO/scripts/qa/make-fixture.sh" "$@"
}

start() {
  "$QA_REPO/scripts/qa/dev-home.sh" start "$H"
}
