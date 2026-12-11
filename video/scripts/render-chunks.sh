#!/usr/bin/env bash
# Renders the film in four 450-frame chunks and joins them without re-encoding the picture.
# Use this where one long render would hit a time limit (CI steps, small sandboxes).
# On a normal machine `npm run render` does the same job in one pass.
# Env: BROWSER=/path/to/chrome-headless-shell (optional), REMOTION_FONTS=local (optional).
#      COMP=<composition id> and NAME=<output name> render another cut, for example
#      COMP=DowelLaunchTypewriter NAME=dowel-launch-typewriter. The default is the original film.
#      FRAMES=<count> for a cut that is not 1800 frames (the long cuts are 2310).
#      The v0.2.0 release film: FRAMES=1680 COMP=DowelV020 NAME=v0.2.0/dowel-v020-launch.
set -euo pipefail
cd "$(dirname "$0")/.."
COMP="${COMP:-DowelLaunch}"
NAME="${NAME:-dowel-launch}"
CH="out/chunks/$NAME"
mkdir -p "$CH" "$(dirname "out/$NAME")"
EXTRA=()
[ -n "${BROWSER:-}" ] && EXTRA+=(--browser-executable="$BROWSER")
SIZE=450
FRAMES="${FRAMES:-1800}"
COUNT=$(( (FRAMES + SIZE - 1) / SIZE ))
: > "$CH/list.txt"
for i in $(seq 1 "$COUNT"); do
  a=$(( (i - 1) * SIZE )); b=$(( i * SIZE - 1 )); [ "$b" -ge "$FRAMES" ] && b=$(( FRAMES - 1 ))
  npx remotion render src/index.ts "$COMP" "$CH/c$i.mov" --frames="$a-$b" --audio-codec=pcm-16 --enforce-audio-track --log=error ${EXTRA[@]+"${EXTRA[@]}"}
  echo "file 'c$i.mov'" >> "$CH/list.txt"
  echo "chunk $i done ($a-$b)"
done
# A chunk with no sound in it must still carry an audio track, and the joined track is padded
# to the picture's length, so the audio never ends before the film does.
ffmpeg -loglevel error -y -f concat -safe 0 -i "$CH/list.txt" -c:v copy -af apad -c:a aac -b:a 192k -shortest -movflags +faststart "out/$NAME.mp4"
echo "wrote out/$NAME.mp4"
