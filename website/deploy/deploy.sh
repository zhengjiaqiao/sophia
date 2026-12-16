#!/usr/bin/env bash
# 官网发布（#187）：同一份构建同时发到阿里云服务器（境内访客）与 Cloudflare Pages（境外访客），在维护者本机跑。
# 部署与回退步骤、解析记录见 docs/website-hosting.md。
#
#   deploy.sh publish    构建（SITE_URL=https://www.sophiakit.com/）→ 传到服务器新版本目录、切过去 → 发 Cloudflare Pages → 两边核对
#   deploy.sh rollback   服务器切回上一个版本（Pages 在面板上回退，见文档）
#   deploy.sh status     服务器上的版本、证书、nginx 配置检查
#   deploy.sh setup      服务器装 nginx 与 acme.sh、放 nginx 配置（第一次，或配置改了之后）
#   deploy.sh cert       把阿里云解析的 AccessKey 传到服务器（权限 600），申请证书并启用官网站点
#   deploy.sh dns list|apply|remove   阿里云解析：列出记录 / 加上官网的三条（切换）/ 删掉这三条（撤回）
#
# 服务器地址与登录密钥读本机 ~/.config/sophia/aliyun.env 的 SOPHIA_SERVER_HOST / SOPHIA_SERVER_USER / SOPHIA_SSH_KEY，
# 不写进仓库。Cloudflare 用本机 wrangler 登录（npx wrangler login）或环境变量 CLOUDFLARE_API_TOKEN。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
ENV_FILE="${HOME}/.config/sophia/aliyun.env"
SITE_URL="https://www.sophiakit.com/"
PAGES_PROJECT="sophiakit"
PAGES_URL="https://${PAGES_PROJECT}.pages.dev/"
WRANGLER="wrangler@4.147.0" # 与 server/package.json 同一版
# wrangler 的使用统计上报在这边连不上，开着会卡住不退出（2026-10-16 实测）
export WRANGLER_SEND_METRICS=false
REMOTE_DIR="/root/sophia-deploy"
SITE_ROOT="/var/www/sophiakit"
KEEP=5 # 服务器上留几个版本

die() { echo "deploy: $*" >&2; exit 1; }
log() { printf '\n==> %s\n' "$*"; }

# 只取这三个键，不 source 整个文件（同一文件里还有 AccessKey）
conf() { sed -n "s/^$1=//p" "$ENV_FILE" | tail -1 | sed -e 's/^["'\'']//' -e 's/["'\'']$//'; }
[ -f "$ENV_FILE" ] || die "缺 ${ENV_FILE}"
HOST="$(conf SOPHIA_SERVER_HOST)"
USER_="$(conf SOPHIA_SERVER_USER)"
KEY="$(conf SOPHIA_SSH_KEY)"
KEY="${KEY/#\~/$HOME}"
[ -n "$HOST" ] && [ -n "$USER_" ] && [ -n "$KEY" ] || die "${ENV_FILE} 里缺 SOPHIA_SERVER_HOST / USER / SSH_KEY"
SSH_OPTS=(-i "$KEY" -o IdentitiesOnly=yes -o ConnectTimeout=15)
# 命令串在本机展开（目录名、版本号这些本机变量），要在服务器上展开的写成 \$
# shellcheck disable=SC2029
remote() { ssh "${SSH_OPTS[@]}" "${USER_}@${HOST}" "$@"; }
upload_setup() {
  rsync -a --delete -e "ssh ${SSH_OPTS[*]}" \
    "${ROOT}/website/deploy/server-setup.sh" "${ROOT}/website/deploy/nginx" "${USER_}@${HOST}:${REMOTE_DIR}/"
}

# 本机构建出的首页与线上的一致：比 index.html 的摘要
digest() { shasum -a 256 | cut -d' ' -f1; }

publish() {
  cd "$ROOT"
  if [ -n "$(git status --porcelain)" ] && [ "${ALLOW_DIRTY:-}" != 1 ]; then
    die "工作区有没提交的改动；正式发布从干净的 main 发（确实要发就 ALLOW_DIRTY=1）"
  fi
  local sha stamp
  sha="$(git rev-parse --short HEAD)"
  stamp="$(date +%Y%m%d-%H%M%S)-${sha}"

  log "构建 ${SITE_URL}（含类型检查与构建检查）"
  SITE_URL="$SITE_URL" make build-site

  log "服务器：传到 releases/${stamp}，切过去"
  remote "mkdir -p ${SITE_ROOT}/releases/${stamp}"
  rsync -a --delete -e "ssh ${SSH_OPTS[*]}" website/dist/ "${USER_}@${HOST}:${SITE_ROOT}/releases/${stamp}/"
  remote "set -e; cd ${SITE_ROOT}; chmod -R a+rX releases/${stamp}
    ln -sfn releases/${stamp} current.new && mv -Tf current.new current
    ls -1d releases/* | sort | head -n -${KEEP} | xargs -r rm -rf
    readlink current"

  log "Cloudflare Pages：${PAGES_PROJECT}"
  npx --yes "$WRANGLER" pages deploy website/dist --project-name "$PAGES_PROJECT" --branch main \
    --commit-hash "$(git rev-parse HEAD)" --commit-message "$(git log -1 --format=%s)" </dev/null

  verify
}

verify() {
  log "核对：两边的首页与本机构建一致"
  local want got_server got_pages
  want="$(digest < "${ROOT}/website/dist/index.html")"
  # 服务器那份在服务器上自己取：维护者本机常开着按域名嗅探的透明代理，会无视 --resolve 自己重新解析（2026-10-16 实测）
  got_server="$(remote "curl -fsS --resolve www.sophiakit.com:443:127.0.0.1 https://www.sophiakit.com/ | sha256sum | cut -d' ' -f1" || true)"
  got_pages="$(curl -fsS "$PAGES_URL" | digest || true)"
  echo "本机构建        ${want}"
  echo "服务器          ${got_server}"
  echo "Cloudflare Pages ${got_pages}"
  [ "$got_server" = "$want" ] || die "服务器上的首页和本机构建不一致"
  # Pages 开了 Web Analytics 时会往页面里插统计脚本，正文就不一样了：这时只比去掉那段之后的
  if [ "$got_pages" != "$want" ]; then
    got_pages="$(curl -fsS "$PAGES_URL" | perl -0pe 's{<!--\s*Cloudflare Pages Analytics\s*-->}{}g; s{<script[^>]*cloudflareinsights[^>]*>.*?</script>}{}gs' | digest || true)"
    [ "$got_pages" = "$want" ] || die "Cloudflare Pages 上的首页和本机构建不一致（刚发布的话等几秒再跑 deploy.sh verify）"
    echo "（Pages 上插了 Web Analytics 统计脚本，去掉后一致）"
  fi
  echo "一致"

  log "核对：下载键的跳转，服务器 → COS，Pages → GitHub（#548）"
  local arch where
  for arch in arm64 x64; do
    where="$(remote "curl -sS -o /dev/null -w '%{http_code} %{redirect_url}' --resolve www.sophiakit.com:443:127.0.0.1 https://www.sophiakit.com/download/mac-${arch}")"
    echo "服务器 /download/mac-${arch}  ${where}"
    case "$where" in "302 https://"*".cos."*".myqcloud.com/latest/"*) ;; *) die "服务器上的下载跳转不对" ;; esac
    where="$(curl -sS -o /dev/null -w '%{http_code} %{redirect_url}' "${PAGES_URL}download/mac-${arch}")"
    echo "Pages  /download/mac-${arch}  ${where}"
    case "$where" in "302 https://github.com/zhengjiaqiao/sophia/releases/latest/download/"*) ;; *) die "Pages 上的下载跳转不对" ;; esac
  done
}

rollback() {
  log "服务器切回上一个版本"
  remote "set -e; cd ${SITE_ROOT}
    cur=\$(readlink current); prev=\$(ls -1d releases/* | sort | grep -B1 -x \"\$cur\" | head -1)
    [ -n \"\$prev\" ] && [ \"\$prev\" != \"\$cur\" ] || { echo '没有更早的版本' >&2; exit 1; }
    ln -sfn \"\$prev\" current.new && mv -Tf current.new current
    echo \"\$cur -> \$prev\""
  echo "Cloudflare Pages 要另外回退：面板 Workers & Pages → ${PAGES_PROJECT} → Deployments → 上一次 → Rollback"
}

setup() {
  # acme.sh 的发布包本机下载、核对摘要再传上去：服务器到 GitHub 不稳（2026-10-16 实测 curl 中途断开）
  local ver sum pkg
  ver="$(sed -n 's/^ACME_VERSION="\(.*\)"$/\1/p' "${ROOT}/website/deploy/server-setup.sh")"
  sum="$(sed -n 's/^ACME_SHA256="\(.*\)"$/\1/p' "${ROOT}/website/deploy/server-setup.sh")"
  pkg="$(mktemp -d)/acme.sh-${ver}.tar.gz"
  log "下载 acme.sh ${ver} 并核对摘要"
  curl -fsSL --retry 3 -o "$pkg" "https://github.com/acmesh-official/acme.sh/archive/refs/tags/${ver}.tar.gz"
  echo "${sum}  ${pkg}" | shasum -a 256 -c -

  log "传配置到服务器 ${REMOTE_DIR}，跑 base"
  remote "mkdir -p ${REMOTE_DIR}"
  upload_setup
  rsync -a -e "ssh ${SSH_OPTS[*]}" "$pkg" "${USER_}@${HOST}:${REMOTE_DIR}/"
  remote "bash ${REMOTE_DIR}/server-setup.sh base"
}

cert() {
  log "AccessKey 传到服务器（权限 600，用完由 acme.sh 存进自己的 account.conf，这份删掉）"
  upload_setup
  sed -n -e 's/^ALIYUN_DNS_ACCESS_KEY_ID=/Ali_Key=/p' -e 's/^ALIYUN_DNS_ACCESS_KEY_SECRET=/Ali_Secret=/p' "$ENV_FILE" |
    remote "umask 077; mkdir -p /root/.config/sophia; cat > /root/.config/sophia/dns.env; grep -c = /root/.config/sophia/dns.env"
  remote "bash ${REMOTE_DIR}/server-setup.sh issue"
}

dns() {
  # AccessKey 只在这条命令的环境里，不 export、不打印
  ALIYUN_DNS_ACCESS_KEY_ID="$(conf ALIYUN_DNS_ACCESS_KEY_ID)" ALIYUN_DNS_ACCESS_KEY_SECRET="$(conf ALIYUN_DNS_ACCESS_KEY_SECRET)" \
    python3 -I "${ROOT}/website/deploy/alidns.py" "$1" "$HOST"
}

case "${1:-}" in
  publish) publish ;;
  verify) verify ;;
  rollback) rollback ;;
  status) upload_setup && remote "bash ${REMOTE_DIR}/server-setup.sh status" ;;
  setup) setup ;;
  cert) cert ;;
  dns) case "${2:-}" in list | apply | remove) dns "$2" ;; *) die "用法：deploy.sh dns list|apply|remove" ;; esac ;;
  *) sed -n '2,13p' "$0" >&2; exit 2 ;;
esac
