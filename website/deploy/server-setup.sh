#!/usr/bin/env bash
# 官网服务器的安装与证书（#187），在服务器上以 root 运行。由本机的 website/deploy/deploy.sh 传上去调用，
# 不要单独拷来拷去：配置文件与本脚本放在服务器的 /root/sophia-deploy/ 下，每次 setup 覆盖。
# 每一步都能重复跑，跑过的跳过。
#
#   server-setup.sh base     装 nginx、rsync、cron，放 nginx 配置（官网站点先不启用），装 acme.sh
#   server-setup.sh issue    按 DNS 验证申请证书（www 与主域名一张），装到 /etc/nginx/ssl/，然后启用官网站点
#                            要先把阿里云解析的 AccessKey 写进 /root/.config/sophia/dns.env（deploy.sh cert 写）
#   server-setup.sh status   在用的版本、证书到期时间、nginx 配置检查
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ACME_VERSION="3.1.6"
# GitHub 发布包的摘要；服务器到 GitHub 不稳，包由本机 deploy.sh 下载、核对后传上来（与这里同一个值）
ACME_SHA256="0d3f9000ac44a6331314742a88c475f79134e24fc991997883652adc59efc486"
ACME_HOME="/root/.acme.sh"
ACME="${ACME_HOME}/acme.sh"
CERT_NAME="www.sophiakit.com"
CERT_DIR="/etc/nginx/ssl/${CERT_NAME}"
SITE_ROOT="/var/www/sophiakit"
DNS_ENV="/root/.config/sophia/dns.env"

log() { printf '\n==> %s\n' "$*"; }

base() {
  log "apt 装 nginx rsync cron curl"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -q
  apt-get install -y -q nginx rsync cron curl ca-certificates

  log "nginx.conf：只留 TLS 1.2 与 1.3"
  sed -i -E 's/^([[:space:]]*)ssl_protocols .*/\1ssl_protocols TLSv1.2 TLSv1.3;/' /etc/nginx/nginx.conf
  grep -n 'ssl_protocols' /etc/nginx/nginx.conf

  log "站点目录 ${SITE_ROOT}"
  mkdir -p "${SITE_ROOT}/releases"

  log "nginx 站点：default 换成兜底；官网配置放进 sites-available（证书到了才启用）"
  install -m 644 "${HERE}/nginx/default.conf" /etc/nginx/sites-available/default
  install -m 644 "${HERE}/nginx/sophiakit.com.conf" /etc/nginx/sites-available/sophiakit.com
  ln -sfn /etc/nginx/sites-available/default /etc/nginx/sites-enabled/default
  nginx -t
  systemctl enable --now nginx
  systemctl reload nginx

  if [ -x "$ACME" ]; then
    log "acme.sh 已装：$("$ACME" --version | tail -1)"
  else
    log "装 acme.sh ${ACME_VERSION}（GitHub 官方仓库的发布包，本机传上来的）"
    pkg="${HERE}/acme.sh-${ACME_VERSION}.tar.gz"
    echo "${ACME_SHA256}  ${pkg}" | sha256sum -c -
    tmp="$(mktemp -d)"
    tar -xzf "$pkg" -C "$tmp"
    (cd "${tmp}/acme.sh-${ACME_VERSION}" && ./acme.sh --install --home "$ACME_HOME" --noprofile)
    rm -rf "$tmp"
  fi
  "$ACME" --set-default-ca --server letsencrypt
  log "续期任务（acme.sh 装的 cron）"
  crontab -l | grep acme.sh
}

issue() {
  if [ -f "$DNS_ENV" ]; then
    # Ali_Key / Ali_Secret：acme.sh 的 dns_ali 认这两个名字；用过一次就存进 account.conf，之后续期从那里读
    set -a
    # shellcheck disable=SC1090
    . "$DNS_ENV"
    set +a
  elif ! grep -q '^SAVED_Ali_Key=' "${ACME_HOME}/account.conf" 2>/dev/null; then
    echo "没有阿里云解析的 AccessKey：先在本机跑 website/deploy/deploy.sh cert" >&2
    exit 1
  fi

  log "申请证书（DNS 验证，ECC）：${CERT_NAME} + sophiakit.com"
  # 已有且没到续期时间时 acme.sh 返回 2，算成功
  "$ACME" --issue --dns dns_ali -d "$CERT_NAME" -d sophiakit.com --keylength ec-256 || [ $? -eq 2 ]

  log "装到 ${CERT_DIR}，续期后自动 reload nginx"
  mkdir -p "$CERT_DIR"
  chmod 700 /etc/nginx/ssl
  "$ACME" --install-cert -d "$CERT_NAME" --ecc \
    --fullchain-file "${CERT_DIR}/fullchain.pem" \
    --key-file "${CERT_DIR}/key.pem" \
    --reloadcmd "systemctl reload nginx"
  chmod 600 "${CERT_DIR}/key.pem"

  # 凭据只留 acme.sh 自己的 account.conf 一处，权限 600
  chmod 700 "$ACME_HOME"
  chmod 600 "${ACME_HOME}/account.conf"
  rm -f "$DNS_ENV"

  log "启用官网站点"
  ln -sfn /etc/nginx/sites-available/sophiakit.com /etc/nginx/sites-enabled/sophiakit.com
  nginx -t
  systemctl reload nginx
}

status() {
  log "在用的版本"
  readlink "${SITE_ROOT}/current" || echo "（还没发布过）"
  ls -1 "${SITE_ROOT}/releases"
  log "证书"
  if [ -f "${CERT_DIR}/fullchain.pem" ]; then
    openssl x509 -in "${CERT_DIR}/fullchain.pem" -noout -subject -enddate -ext subjectAltName
  else
    echo "（还没申请）"
  fi
  log "nginx"
  nginx -t
  ls -l /etc/nginx/sites-enabled/
}

case "${1:-}" in
  base) base ;;
  issue) issue ;;
  status) status ;;
  *) echo "用法：$0 base|issue|status" >&2; exit 2 ;;
esac
