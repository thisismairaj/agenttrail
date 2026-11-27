#!/usr/bin/env bash
# Nightly backup of the trial collector's embedded database. The service stops for a few seconds so the copy is
# consistent; the SDKs retry while it is down. Keeps 14 days.
set -euo pipefail
dir=/home/agenttrail/backups
stamp="$(date -u +%Y%m%d-%H%M%S)"
systemctl stop agenttrail.service
trap 'systemctl start agenttrail.service' EXIT
tar -czf "$dir/pgdata-$stamp.tar.gz" -C /home/agenttrail/data pgdata
chown agenttrail:agenttrail "$dir/pgdata-$stamp.tar.gz"
chmod 600 "$dir/pgdata-$stamp.tar.gz"
find "$dir" -name 'pgdata-*.tar.gz' -mtime +14 -delete
