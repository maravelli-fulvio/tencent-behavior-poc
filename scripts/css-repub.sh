#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
SRC="${CSS_SRC_HLS:-http://33267.liveplay.myqcloud.com/live/noxtec-cam01.m3u8}"
LOG=reports/ffmpeg-repub.log
mkdir -p reports
while true; do
  PUSH=$(node scripts/css-urls.js 2>/dev/null | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).pushUrl')
  echo "$(date -u +%FT%TZ) start $PUSH" | tee -a "$LOG"
  # -re = realtime; required so CSS stays active
  ffmpeg -hide_banner -loglevel warning -re \
    -rw_timeout 15000000 \
    -i "$SRC" \
    -c copy -f flv -flvflags no_duration_filesize \
    "$PUSH" >>"$LOG" 2>&1 || true
  echo "$(date -u +%FT%TZ) exit; retry 2s" | tee -a "$LOG"
  sleep 2
done
