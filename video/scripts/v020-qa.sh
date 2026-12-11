#!/usr/bin/env bash
# QA for the v0.2.0 release film, run on the rendered file (not on a fresh still render):
#   out/v0.2.0/qa/beat-NN-<name>.png      one frame of every beat, cut from the MP4
#   out/v0.2.0/qa/dowel-v020-beats-360.png  the same frames at phone width, on one sheet
#   out/v0.2.0/dowel-v020-poster.png      the poster (the end card)
#   out/v0.2.0/qa/ffprobe.txt             stream facts, checked against what the film must be
#   out/v0.2.0/qa/earlier-assets.txt      md5 of every earlier published asset, checked against git
# Then copies the film and poster next to the cards in docs/assets/v0.2.0/.
# Run after: FRAMES=1680 COMP=DowelV020 NAME=v0.2.0/dowel-v020-launch npm run render:chunks
set -euo pipefail
cd "$(dirname "$0")/.."
FILM=out/v0.2.0/dowel-v020-launch.mp4
QA=out/v0.2.0/qa
PUBLISHED=../docs/assets
mkdir -p "$QA" "$PUBLISHED/v0.2.0"
rm -f "$QA"/beat-*.png

# name:seconds, one per beat. Times sit inside each beat's hold (see src/v020-timeline.ts).
BEATS="01-audit-findings:3.0 02-warning-check:5.6 03-edit-denied:8.2 04-shell-workaround:10.1 05-effect-held:12.8 06-two-lanes:15.3 07-collision-before-tsc:19.2 08-measured:23.2 09-end-card:27.4"
INPUTS=()
for beat in $BEATS; do
  ffmpeg -loglevel error -y -ss "${beat#*:}" -i "$FILM" -frames:v 1 "$QA/beat-${beat%%:*}.png"
  INPUTS+=(-i "$QA/beat-${beat%%:*}.png")
done
ffmpeg -loglevel error -y "${INPUTS[@]}" -filter_complex "$(for i in 0 1 2 3 4 5 6 7 8; do printf '[%s:v]scale=360:-2[s%s];' $i $i; done)[s0][s1][s2][s3][s4][s5][s6][s7][s8]vstack=inputs=9" "$QA/dowel-v020-beats-360.png"
cp "$QA/beat-09-end-card.png" out/v0.2.0/dowel-v020-poster.png

probe() { ffprobe -v error -select_streams "$1" -show_entries "stream=$2" -of default=nw=1 "$FILM"; }
{
  echo "# $FILM"
  probe v:0 codec_name,pix_fmt,width,height,r_frame_rate,nb_frames,duration
  probe a:0 codec_name,sample_rate,channels,duration
} > "$QA/ffprobe.txt"
cat "$QA/ffprobe.txt"
for want in codec_name=h264 pix_fmt=yuv420p width=1920 height=1080 r_frame_rate=60/1 nb_frames=1680 codec_name=aac; do
  grep -qx "$want" "$QA/ffprobe.txt" || { echo "FAIL: expected $want"; exit 1; }
done
# Picture and sound both run the film's 28 seconds, to within one frame.
awk -F= '$1 == "duration" { if ($2 < 27.98 || $2 > 28.02) { print "FAIL: duration " $2; bad = 1 } } END { exit bad }' "$QA/ffprobe.txt"

# Earlier cuts and cards: every published file outside v0.2.0/ must be the committed one.
{
  echo "# md5 of earlier published assets; all match git HEAD ($(git rev-parse --short HEAD))"
  git ls-files "$PUBLISHED" | grep -v '/v0\.2\.0/' | while read -r file; do
    [ "$(git hash-object "$file")" = "$(git rev-parse "HEAD:./$file")" ] || { echo "FAIL: $file differs from HEAD" >&2; exit 1; }
    echo "$(md5 -q "$file" 2>/dev/null || md5sum "$file" | cut -d' ' -f1)  ${file#../}"
  done
} > "$QA/earlier-assets.txt"
cat "$QA/earlier-assets.txt"

cp "$FILM" out/v0.2.0/dowel-v020-poster.png "$PUBLISHED/v0.2.0/"
echo "QA passed. Film and poster copied to docs/assets/v0.2.0/."
