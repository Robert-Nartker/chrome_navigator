#!/usr/bin/env bash
# Builds the gala's silent loop video, site/media/gala-loop.mp4:
#   hook card → the demo (site/media/navi-demo.mp4, 0:03–1:23, its own captions) → results → privacy → end card (QR).
# The cards are docs/gala/loop/cards.html, rendered at 1920x1080 with Playwright. Needs ffmpeg.
set -euo pipefail
ROOT=$(git rev-parse --show-toplevel)
cd "$ROOT"
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

node docs/gala/loop/render-cards.mjs "$WORK"

FADE=0.5
# Durations in seconds. The demo segment is 80 s (San Diego Zoo, NASA, Allbirds, the playground inbox).
HOOK=5; RESULTS=9; PRIVACY=7; END=8; DEMO_FROM=3; DEMO_TO=83
DEMO=$((DEMO_TO - DEMO_FROM))

ffmpeg -v error -y \
  -loop 1 -framerate 30 -t $HOOK -i "$WORK/hook.png" \
  -ss $DEMO_FROM -to $DEMO_TO -i site/media/navi-demo.mp4 \
  -loop 1 -framerate 30 -t $RESULTS -i "$WORK/results.png" \
  -loop 1 -framerate 30 -t $PRIVACY -i "$WORK/privacy.png" \
  -loop 1 -framerate 30 -t $END -i "$WORK/end.png" \
  -filter_complex "
    [0:v]format=yuv420p,setsar=1,fps=30[a];
    [1:v]scale=1920:1080,format=yuv420p,setsar=1,fps=30,setpts=PTS-STARTPTS[b];
    [2:v]format=yuv420p,setsar=1,fps=30[c];
    [3:v]format=yuv420p,setsar=1,fps=30[d];
    [4:v]format=yuv420p,setsar=1,fps=30[e];
    [a][b]xfade=transition=fade:duration=$FADE:offset=$(echo "$HOOK - $FADE" | bc)[ab];
    [ab][c]xfade=transition=fade:duration=$FADE:offset=$(echo "$HOOK + $DEMO - 2*$FADE" | bc)[abc];
    [abc][d]xfade=transition=fade:duration=$FADE:offset=$(echo "$HOOK + $DEMO + $RESULTS - 3*$FADE" | bc)[abcd];
    [abcd][e]xfade=transition=fade:duration=$FADE:offset=$(echo "$HOOK + $DEMO + $RESULTS + $PRIVACY - 4*$FADE" | bc),fade=t=out:st=$(echo "$HOOK + $DEMO + $RESULTS + $PRIVACY + $END - 5*$FADE - 0.4" | bc):d=0.4:color=0x0f0e17[v]" \
  -map "[v]" -an -c:v libx264 -preset slow -crf 27 -pix_fmt yuv420p -movflags +faststart \
  site/media/gala-loop.mp4

ffprobe -v error -show_entries format=duration,size -of compact site/media/gala-loop.mp4
