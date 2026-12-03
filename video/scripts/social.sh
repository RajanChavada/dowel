#!/usr/bin/env bash
# Renders the five social cards and a 360px-wide copy of each, for the phone-feed check.
#   out/social/<name>.png        3200x1800 (the 1600x900 canvas at 2x)
#   out/social/<name>-360.png    what a 360px-wide feed shows
# The subtraction rules (40px floor, no dashes, no dot chains, no capitals) are assertions in
# src/social/rules.tsx: a card that breaks one fails here instead of rendering.
# Usage: bash scripts/social.sh [--publish]    --publish also copies the PNGs to ../docs/assets
set -euo pipefail
OUT=out/social
mkdir -p "$OUT"
CARDS=(dowel-problem dowel-how-it-works dowel-benchmark-results dowel-guardrails-overview dowel-benchmark-journey)

for card in "${CARDS[@]}"; do
  npx remotion still src/social/index.tsx "$card" "$OUT/$card.png" --scale=2 --log=error ${BROWSER:+--browser-executable="$BROWSER"}
  ffmpeg -loglevel error -y -i "$OUT/$card.png" -vf scale=360:-1:flags=lanczos -frames:v 1 "$OUT/$card-360.png"
  echo "wrote $OUT/$card.png and $OUT/$card-360.png"
done

if [ "${1:-}" = "--publish" ]; then
  for card in "${CARDS[@]}"; do cp "$OUT/$card.png" "../docs/assets/$card.png"; done
  echo "copied to ../docs/assets"
fi
