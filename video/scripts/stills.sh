#!/usr/bin/env bash
# Stills cut from the rendered film with ffmpeg, for the visual check.
#   - one full-resolution PNG per beat (two for the hero catch), and a contact sheet of all ten
#   - a phone-feed copy of every one, 540px wide, and a contact sheet of those at 1:1
# Usage: bash scripts/stills.sh [video] [outdir]
#        PACE=long bash scripts/stills.sh out/dowel-launch-long.mp4 out/stills-long   (the 38.5s cuts)
set -euo pipefail
VIDEO="${1:-out/dowel-launch.mp4}"
OUT="${2:-out/stills}"
mkdir -p "$OUT"

grab() { ffmpeg -loglevel error -y -ss "$1" -i "$VIDEO" -frames:v 1 "$2"; }

# beat : seconds on the film clock (see src/timeline.ts), each at a settled moment with its caption up.
# The hero catch has two captions, so it gets two frames.
BEATS=(
  "1-both-done:1.80"
  "2-merge-fails:4.40"
  "3-setup:6.40"
  "4-api-tries-to-finish:7.90"
  "5a-hero-blocked:11.30"
  "5b-hero-catch:15.50"
  "6-fix:19.80"
  "7-merge-clean:22.90"
  "8-stat:25.90"
  "9-end-card:29.40"
)
# The long cuts hold each beat longer (src/pace.ts), so the same moments fall later.
if [ "${PACE:-}" = "long" ]; then
  BEATS=(
    "1-both-done:2.31"
    "2-merge-fails:6.00"
    "3-setup:8.70"
    "4-api-tries-to-finish:11.61"
    "5a-hero-blocked:16.34"
    "5b-hero-catch:21.11"
    "6-fix:25.92"
    "7-merge-clean:29.47"
    "8-stat:33.15"
    "9-end-card:37.40"
  )
fi
sheet() { # sheet <suffix> <width> <output>: all ten stills, two per row
  local inputs=() filter="" n=0
  for entry in "${BEATS[@]}"; do
    inputs+=(-i "$OUT/${entry%%:*}$1.png"); filter+="[$n]scale=$2:-1[s$n];"; n=$((n + 1))
  done
  ffmpeg -loglevel error -y "${inputs[@]}" -filter_complex "${filter}[s0][s1]hstack[r0];[s2][s3]hstack[r1];[s4][s5]hstack[r2];[s6][s7]hstack[r3];[s8][s9]hstack[r4];[r0][r1][r2][r3][r4]vstack=5" -frames:v 1 "$3"
  echo "wrote $3"
}

for entry in "${BEATS[@]}"; do
  IFS=: read -r name t <<<"$entry"
  grab "$t" "$OUT/$name.png"
  # Phone feed: 540px wide, no upscaling.
  ffmpeg -loglevel error -y -i "$OUT/$name.png" -vf scale=540:-1:flags=lanczos -frames:v 1 "$OUT/$name-phone-540.png"
  echo "wrote $OUT/$name.png and $OUT/$name-phone-540.png"
done
sheet "" 960 "$OUT/all-beats.png"
sheet "-phone-540" 540 "$OUT/all-beats-phone-540.png"
