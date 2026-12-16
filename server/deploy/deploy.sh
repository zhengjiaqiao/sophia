#!/usr/bin/env bash
# 本机运行：打包服务器版、传到服务器、安装并重启（ADR 0006）。用法：deploy/deploy.sh <prod|test>
# 服务器地址与密钥从 ~/.config/sophia/aliyun.env 读（SOPHIA_SERVER_HOST、SOPHIA_SERVER_USER、SOPHIA_SSH_KEY），不进仓库。
# 第一次部署某个实例时生成管理口令：存进本机钥匙串（服务名 sophia-api-admin-<实例>），经 ssh 标准输入写到服务器，不打印
set -euo pipefail

inst=${1:?usage: deploy/deploy.sh <prod|test>}
case "$inst" in prod|test) ;; *) echo "unknown instance: $inst" >&2; exit 2 ;; esac
cd "$(dirname "$0")/.."

set -a; . "$HOME/.config/sophia/aliyun.env"; set +a
key=${SOPHIA_SSH_KEY:-$HOME/.ssh/sophia_aliyun}
remote() { ssh -i "${key/#\~/$HOME}" -o BatchMode=yes "${SOPHIA_SERVER_USER:-root}@$SOPHIA_SERVER_HOST" "$@"; }

npm run --silent build:node

# 管理口令：服务器上没有才建
if ! remote "test -f /etc/sophia-api/$inst.env"; then
  service=sophia-api-admin-$inst
  token=$(security find-generic-password -s "$service" -w 2>/dev/null || true)
  if [ -z "$token" ]; then
    token=$(openssl rand -hex 24)
    security add-generic-password -s "$service" -a sophia -w "$token"
  fi
  port=$([ "$inst" = prod ] && echo 8787 || echo 8788)
  printf 'SOPHIA_API_PORT=%s\nADMIN_TOKEN=%s\n' "$port" "$token" |
    remote "umask 077 && mkdir -p /etc/sophia-api && cat > /etc/sophia-api/$inst.env"
  unset token
fi

stage=/tmp/sophia-api-stage-$inst
COPYFILE_DISABLE=1 tar --no-mac-metadata -czf - dist/server.mjs migrations migrations-feedback deploy |
  remote "rm -rf $stage && mkdir -p $stage && tar --warning=no-unknown-keyword -xzf - -C $stage && bash $stage/deploy/install.sh $inst && rm -rf $stage"
