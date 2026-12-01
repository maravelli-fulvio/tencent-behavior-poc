#!/usr/bin/env bash
cd "$(dirname "$0")/.."
while true; do
  if ! lsof -iTCP:8788 -sTCP:LISTEN >/dev/null 2>&1; then
    echo "$(date -u +%FT%TZ) restarting server" >> reports/monitor-server.log
    node server.js >> reports/monitor-server.log 2>&1 &
  fi
  sleep 5
done
