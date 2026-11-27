#!/usr/bin/env bash
# One-time setup of the hosted trial collector on a CloudPanel server (run as root).
# Creates the site user and the HTTPS reverse proxy with CloudPanel, installs Node 24 for that user only,
# and installs the systemd service and the nightly backup. Nothing else on the server is changed.
# Usage: DOMAIN=trail.example.com PORT=8797 bash setup-server.sh
set -euo pipefail
DOMAIN="${DOMAIN:?set DOMAIN}"
PORT="${PORT:-8797}"
APP_USER="agenttrail"
NODE_VERSION="v24.20.0"
HOME_DIR="/home/$APP_USER"

if ss -ltn | grep -q ":$PORT "; then echo "port $PORT is already in use" >&2; exit 1; fi

if ! id "$APP_USER" >/dev/null 2>&1; then
  pw="$(openssl rand -base64 24)"
  clpctl site:add:reverse-proxy --domainName="$DOMAIN" --reverseProxyUrl="http://127.0.0.1:$PORT" \
    --siteUser="$APP_USER" --siteUserPassword="$pw"
  unset pw
fi
clpctl lets-encrypt:install:certificate --domainName="$DOMAIN" || echo "certificate not issued yet: check DNS, then rerun this line"

# Node 24 in the app user's home, not system-wide (the server's own node stays as it is)
if [ ! -x "$HOME_DIR/node/bin/node" ]; then
  tmp="$(mktemp -d)"
  curl -fsSL "https://nodejs.org/dist/$NODE_VERSION/node-$NODE_VERSION-linux-x64.tar.xz" -o "$tmp/node.tar.xz"
  curl -fsSL "https://nodejs.org/dist/$NODE_VERSION/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt"
  (cd "$tmp" && grep " node-$NODE_VERSION-linux-x64.tar.xz\$" SHASUMS256.txt | sed "s#node-$NODE_VERSION-linux-x64.tar.xz#node.tar.xz#" | sha256sum -c -)
  mkdir -p "$HOME_DIR/node" && tar -xJf "$tmp/node.tar.xz" -C "$HOME_DIR/node" --strip-components=1
  rm -rf "$tmp"
fi

mkdir -p "$HOME_DIR/app" "$HOME_DIR/data" "$HOME_DIR/backups"
# secrets live in a root-and-app-only file, generated here and never printed
if [ ! -f "$HOME_DIR/.env" ]; then
  umask 077
  {
    echo "PORT=$PORT"
    echo "PGLITE_DIR=$HOME_DIR/data/pgdata"
    echo "AGENTTRAIL_TRUST_PROXY=1"
    echo "AGENTTRAIL_PROJECT_NAME=\"agenttrail demo\""
    echo "AGENTTRAIL_SIGNING_KEY=$(openssl rand -hex 32)"
    echo "AGENTTRAIL_BOOTSTRAP_KEY=at_$(openssl rand -hex 24)"
  } > "$HOME_DIR/.env"
fi
chown -R "$APP_USER:$APP_USER" "$HOME_DIR/node" "$HOME_DIR/app" "$HOME_DIR/data" "$HOME_DIR/backups" "$HOME_DIR/.env"
chmod 600 "$HOME_DIR/.env"

install -m 644 "$(dirname "$0")/agenttrail.service" /etc/systemd/system/agenttrail.service
install -m 755 "$(dirname "$0")/backup.sh" /usr/local/sbin/agenttrail-backup
echo "30 3 * * * root /usr/local/sbin/agenttrail-backup" > /etc/cron.d/agenttrail-backup
systemctl daemon-reload
systemctl enable agenttrail.service
echo "setup done; now run deploy.sh to install the app and start it"
