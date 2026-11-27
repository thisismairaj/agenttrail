#!/usr/bin/env bash
# Builds the collector locally and installs it on the trial server, then restarts it and checks /health.
# Run from the repo root on the workstation: SSH_HOST=my-server DOMAIN=trail.example.com bash deploy/trial/deploy.sh
set -euo pipefail
SSH_HOST="${SSH_HOST:?set SSH_HOST}"
DOMAIN="${DOMAIN:?set DOMAIN}"
out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT

for entry in server admin; do
  npx --no-install esbuild "apps/collector/src/$entry.ts" --bundle --platform=node --format=esm --target=node24 \
    --external:pg --external:pg-native --external:@electric-sql/pglite --outfile="$out/dist/$entry.mjs"
done
cp apps/collector/src/schema.sql "$out/dist/"
node -e '
  const lock = require("./package-lock.json").packages;
  const v = (n) => lock["node_modules/" + n].version;
  require("fs").writeFileSync(process.argv[1], JSON.stringify({
    name: "agenttrail-collector", private: true, type: "module",
    dependencies: { "@electric-sql/pglite": v("@electric-sql/pglite"), pg: v("pg") },
  }, null, 2));
' "$out/package.json"
tar -czf "$out/app.tar.gz" -C "$out" dist package.json

scp -q "$out/app.tar.gz" "$SSH_HOST:/tmp/agenttrail-app.tar.gz"
ssh "$SSH_HOST" bash -s <<'REMOTE'
set -euo pipefail
cd /home/agenttrail/app
sudo -u agenttrail tar -xzf /tmp/agenttrail-app.tar.gz -C /home/agenttrail/app
rm -f /tmp/agenttrail-app.tar.gz
sudo -u agenttrail env PATH=/home/agenttrail/node/bin:/usr/bin:/bin npm install --omit=dev --no-audit --no-fund --silent
systemctl restart agenttrail.service
sleep 3
systemctl is-active agenttrail.service
. /home/agenttrail/.env && curl -fsS "http://127.0.0.1:$PORT/health"
REMOTE
echo
curl -fsS "https://$DOMAIN/health" && echo " (public health check)"
