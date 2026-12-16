#!/usr/bin/env bash
# 在服务器上以 root 运行（由 deploy.sh 传上来后调用）：装 Node、装 / 换代码、systemd 服务、nginx 站点。可重复运行。
# 用法：install.sh <prod|test>   代码与迁移在本脚本上一级目录（deploy.sh 传上来的暂存目录）
set -euo pipefail

NODE_VERSION=v24.22.0
NODE_MIRROR=https://registry.npmmirror.com/-/binary/node   # 国内镜像，与 nodejs.org/dist 同结构
# 校验和写死在这里（取自 https://nodejs.org/dist/v24.22.0/SHASUMS256.txt），不信镜像上的校验和文件：
# 镜像被改了包和校验和文件一起改也过不了。换版本时两个一起换
NODE_SHA256_X64=cc2f601cee82d9a5a233302fe307abc600727035fd7d2c3a3571755989e95008
NODE_SHA256_ARM64=fef00bb4d36e1c50104a9775a10359beee98f162b4104dd12472c75065c6a143

inst=${1:?usage: install.sh <prod|test>}
case "$inst" in
  prod) host=api.sophiakit.com; port=8787 ;;
  test) host=api-test.sophiakit.com; port=8788 ;;
  *) echo "unknown instance: $inst" >&2; exit 2 ;;
esac
stage=$(cd "$(dirname "$0")/.." && pwd)

# 1. Node（固定版本，按上面写死的 sha256 校验后解到 /opt/node-<版本>，/opt/node 指过去）
if [ "$(/opt/node/bin/node --version 2>/dev/null || true)" != "$NODE_VERSION" ]; then
  case "$(uname -m)" in
    x86_64) arch=x64; sha=$NODE_SHA256_X64 ;;
    aarch64) arch=arm64; sha=$NODE_SHA256_ARM64 ;;
    *) echo "unsupported arch" >&2; exit 1 ;;
  esac
  name=node-$NODE_VERSION-linux-$arch
  tmp=$(mktemp -d)
  curl -fsSL "$NODE_MIRROR/$NODE_VERSION/$name.tar.xz" -o "$tmp/$name.tar.xz"
  echo "$sha  $tmp/$name.tar.xz" | sha256sum -c -
  rm -rf "/opt/$name" && tar -xJf "$tmp/$name.tar.xz" -C /opt
  ln -sfn "/opt/$name" /opt/node
  rm -rf "$tmp"
fi
/opt/node/bin/node -e 'require("node:sqlite")'

# 2. 口令文件由 deploy.sh 先建好（不经这里打印）
[ -f "/etc/sophia-api/$inst.env" ] || { echo "/etc/sophia-api/$inst.env missing" >&2; exit 1; }

# 3. 代码：先放到旁边再整目录换上，上一版留在 .old
dest=/opt/sophia-api/$inst
mkdir -p /opt/sophia-api
rm -rf "$dest.new"
mkdir -p "$dest.new"
cp "$stage/dist/server.mjs" "$dest.new/"
cp -r "$stage/migrations" "$stage/migrations-feedback" "$dest.new/"
rm -rf "$dest.old"
if [ -d "$dest" ]; then mv "$dest" "$dest.old"; fi
mv "$dest.new" "$dest"

# 4. systemd
install -m 644 "$stage/deploy/sophia-api@.service" /etc/systemd/system/sophia-api@.service
systemctl daemon-reload
systemctl enable "sophia-api@$inst" >/dev/null 2>&1
systemctl restart "sophia-api@$inst"
code=000
for _ in $(seq 1 20); do
  code=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/v1/daily" || true)
  [ "$code" = 405 ] && break
  sleep 0.5
done
if [ "$code" != 405 ]; then
  echo "sophia-api@$inst did not come up (GET /v1/daily -> $code)" >&2
  journalctl -u "sophia-api@$inst" -n 20 --no-pager >&2
  exit 1
fi
echo "sophia-api@$inst up on 127.0.0.1:$port"

# 5. nginx：只动自己的文件。证书（acme.sh 装到 /etc/nginx/ssl/<域名>/）还没有就先不启用站点
if command -v nginx >/dev/null; then
  install -m 644 "$stage/deploy/nginx-sophia-api.conf" /etc/nginx/conf.d/sophia-api.conf
  sed -e "s/@HOST@/$host/g" -e "s/@PORT@/$port/g" "$stage/deploy/nginx-site.conf.in" > "/etc/nginx/sites-available/$host"
  if [ -f "/etc/nginx/ssl/$host/fullchain.pem" ]; then
    ln -sfn "/etc/nginx/sites-available/$host" "/etc/nginx/sites-enabled/$host"
  else
    echo "no certificate for $host yet: site written but not enabled" >&2
  fi
  nginx -t && systemctl reload nginx
else
  echo "nginx not installed: skipped site" >&2
fi
