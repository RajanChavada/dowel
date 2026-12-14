#!/usr/bin/env bash
# Renders cuts of the v0.1.3 owner film in 450-frame chunks with the sound track enforced, joins
# them without re-encoding the picture, and checks the result. Everything stays under
# out/v0.1.3-owner/<label>: chunks in chunks/<cut>/, films in films/. The label must be new: it is
# reserved before anything is written, so earlier cuts and sheets stay as they were. Nothing is
# copied anywhere else.
#
#   bash scripts/owner-render.sh film-1 DowelOwner
#   bash scripts/owner-render.sh film-2 DowelOwnerLong DowelOwnerTypewriter
#   bash scripts/owner-render.sh film-3 all          the six cuts, one after another
# Env: REMOTION_FONTS=local for the bundled fonts, BROWSER=/path/to/chrome-headless-shell.
set -euo pipefail
cd "$(dirname "$0")/.."
ALL=(DowelOwner DowelOwnerTypewriter DowelOwnerTypewriterMoving DowelOwnerLong DowelOwnerTypewriterLong DowelOwnerTypewriterMovingLong)
fail() { echo "owner-render: $1" >&2; exit 1; }
# Exact membership, one whole name against each entry.
is_in() { local x="$1" y; shift; for y in "$@"; do [ "$y" = "$x" ] && return 0; done; return 1; }

# Everything is checked before the label is reserved, and the label before anything is written.
[ "$#" -ge 2 ] || fail "usage: bash scripts/owner-render.sh <new label> <all | cut ...>"
LABEL="$1"
shift
[[ "$LABEL" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]*$ ]] || fail "label \"$LABEL\": use a plain new name that starts with a letter or a number"
if [ "$1" = all ]; then
  [ "$#" -eq 1 ] || fail "all renders the six cuts; give it alone or name the cuts"
  CUTS=("${ALL[@]}")
else
  CUTS=("$@")
fi
SEEN=()
for CUT in "${CUTS[@]}"; do
  is_in "$CUT" "${ALL[@]}" || fail "unknown cut \"$CUT\"; the cuts are ${ALL[*]}"
  ! is_in "$CUT" ${SEEN[@]+"${SEEN[@]}"} || fail "$CUT is named twice"
  SEEN+=("$CUT")
done
OUT="out/v0.1.3-owner/$LABEL"
mkdir -p out/v0.1.3-owner
mkdir "$OUT" 2>/dev/null || fail "$OUT exists. Pick a new label; earlier cuts and sheets are kept as they are."

EXTRA=()
[ -n "${BROWSER:-}" ] && EXTRA+=(--browser-executable="$BROWSER")
SIZE=450
probe() { ffprobe -v error -select_streams "$1" -show_entries "$2" -of default=nw=1:nk=1 "$3"; }

for CUT in "${CUTS[@]}"; do
  # DowelOwnerTypewriterMovingLong -> dowel-v013-owner-typewriter-moving-long
  NAME="dowel-v013-owner$(echo "${CUT#DowelOwner}" | sed -E 's/([A-Z])/-\1/g' | tr '[:upper:]' '[:lower:]')"
  FILM="$OUT/films/$NAME.mp4"
  CH="$OUT/chunks/$CUT"
  [[ "$CUT" == *Long ]] && FRAMES=2310 || FRAMES=1800
  SECS="$(awk -v f="$FRAMES" 'BEGIN { printf "%.6f", f / 60 }')"
  mkdir -p "$CH" "$OUT/films"
  : > "$CH/list.txt"
  for i in $(seq 1 $(( (FRAMES + SIZE - 1) / SIZE ))); do
    a=$(( (i - 1) * SIZE )); b=$(( i * SIZE - 1 )); [ "$b" -ge "$FRAMES" ] && b=$(( FRAMES - 1 ))
    ./node_modules/.bin/remotion render src/owner-index.tsx "$CUT" "$CH/c$i.mov" --frames="$a-$b" --audio-codec=pcm-16 --enforce-audio-track --log=error ${EXTRA[@]+"${EXTRA[@]}"}
    [ "$(probe a:0 stream=codec_name "$CH/c$i.mov")" = pcm_s16le ] || fail "chunk $i of $CUT has no sound track"
    echo "file 'c$i.mov'" >> "$CH/list.txt"
    echo "$CUT: chunk $i done ($a-$b)"
  done
  # The chunks carry millisecond timestamps (each 450-frame chunk lasts 7.499625 s), so the picture
  # is put back on exact 1/60 s ticks. A chunk with no sound still carries a silent track; the
  # joined track is padded to the film's exact length and cut there. No -shortest: it ends the
  # sound at the last frame's start, up to 15 ms early, even with -t.
  ffmpeg -loglevel error -y -f concat -safe 0 -i "$CH/list.txt" -c:v copy -video_track_timescale 60 -af "apad=whole_dur=$SECS" -c:a aac -b:a 192k -t "$SECS" -movflags +faststart "$FILM"

  [ "$(probe v:0 stream=codec_name "$FILM")" = h264 ] || fail "$FILM is not H.264"
  [ "$(probe v:0 stream=pix_fmt "$FILM")" = yuv420p ] || fail "$FILM is not yuv420p"
  [ "$(probe v:0 stream=width,height "$FILM" | paste -sd x -)" = 1920x1080 ] || fail "$FILM is not 1920x1080"
  [ "$(probe v:0 stream=r_frame_rate,avg_frame_rate "$FILM" | paste -sd , -)" = 60/1,60/1 ] || fail "$FILM is not 60 fps throughout"
  [ "$(probe v:0 stream=time_base "$FILM")" = 1/60 ] || fail "$FILM is not on a 1/60 s clock"
  PTS="$(ffprobe -v error -select_streams v:0 -show_entries packet=pts -of csv=p=0 "$FILM" | sort -n | uniq)"
  [ "$(echo "$PTS" | wc -l | tr -d ' ')" = "$FRAMES" ] && [ "$(echo "$PTS" | head -1)" = 0 ] && [ "$(echo "$PTS" | tail -1)" = $(( FRAMES - 1 )) ] \
    || fail "$FILM does not show frames 0 to $(( FRAMES - 1 )) once each"
  [ "$(probe v:0 stream=start_pts "$FILM")" = 0 ] && [ "$(probe v:0 stream=duration_ts "$FILM")" = "$FRAMES" ] || fail "the picture in $FILM does not run 0 to $SECS s"
  # The sound, in its own ticks: AAC, starting at or before 0 and lasting at least FRAMES/60 s.
  [ "$(probe a:0 stream=codec_name "$FILM")" = aac ] || fail "$FILM has no AAC sound track"
  awk -v tb="$(probe a:0 stream=time_base "$FILM")" -v start="$(probe a:0 stream=start_pts "$FILM")" -v dur="$(probe a:0 stream=duration_ts "$FILM")" -v f="$FRAMES" \
    'BEGIN { split(tb, r, "/"); exit !(start <= 0 && (start + dur) * r[1] * 60 >= f * r[2]) }' \
    || fail "the sound in $FILM ends before the last frame does ($(probe a:0 stream=duration "$FILM") s of $SECS s)"
  echo "wrote $FILM ($FRAMES frames on 1/60 s ticks, $SECS s; H.264 yuv420p 1920x1080; AAC to the end)"
done
