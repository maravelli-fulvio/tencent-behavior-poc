#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
mkdir -p reports
while true; do
  if ! curl -sf -m 3 -o /dev/null http://127.0.0.1:8788/; then
    echo "$(date -Iseconds) restart server" >> reports/keep-public.log
    pkill -f 'node server.js' 2>/dev/null || true
    sleep 1
    nohup node server.js >> reports/monitor-server.log 2>&1 &
    sleep 2
  fi
  if command -v cloudflared >/dev/null 2>&1 && pgrep -f 'cloudflared tunnel --url' >/dev/null 2>&1; then
    :
  elif command -v cloudflared >/dev/null 2>&1; then
    echo "$(date -Iseconds) restart cloudflared" >> reports/keep-public.log
    nohup cloudflared tunnel --url http://127.0.0.1:8788 --no-autoupdate >> reports/cloudflared.log 2>&1 &
    sleep 4
    grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' reports/cloudflared.log | tail -1 > reports/PUBLIC_URL.txt || true
  else
    if ! curl -sf -m 3 -o /dev/null http://127.0.0.1:4040/api/tunnels; then
      echo "$(date -Iseconds) restart ngrok" >> reports/keep-public.log
      pkill -f 'ngrok http' 2>/dev/null || true
      sleep 1
      nohup ngrok http 8788 --log=stdout >> reports/ngrok.log 2>&1 &
      sleep 4
    fi
    curl -s -m 3 http://127.0.0.1:4040/api/tunnels 2>/dev/null | python3 -c 'import sys,json
try:
 d=json.load(sys.stdin)
 u=[t["public_url"] for t in d.get("tunnels",[]) if str(t.get("public_url","")).startswith("https")]
 open("reports/PUBLIC_URL.txt","w").write((u[0] if u else "")+"\n")
except: pass' || true
  fi
  sleep 15
done
