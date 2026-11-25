#!/bin/sh
# The README's popup images (docs/images/), from the dev preview with made-up accounts
# (dev/mock-chrome.js), in English and Chinese, light and dark, at 2x.
#
#   python3 -m http.server 8765    # in another terminal, from the repository root
#   sh scripts/screenshots.sh       # PORT=… and CHROME=… to change either
#
# Window heights are where each page's frame ends (the Chinese text wraps less, so its pages are
# shorter); after a change to the popup's layout, look at the images and adjust them here.
set -eu
cd "$(dirname "$0")/.."
PORT="${PORT:-8765}"
CHROME="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
OUT=docs/images
PROFILE="$(mktemp -d)"
trap 'rm -rf "$PROFILE"' EXIT
mkdir -p "$OUT"

shot() { # name height query
  "$CHROME" --headless=new --disable-gpu --hide-scrollbars --user-data-dir="$PROFILE" \
    --force-device-scale-factor=2 --window-size="476,$2" --virtual-time-budget=6000 \
    --screenshot="$OUT/$1.png" "http://127.0.0.1:$PORT/dev/preview.html?$3" >/dev/null 2>&1
  echo "$OUT/$1.png"
}

for theme in light dark; do
  for lang in en zh; do
    if [ "$lang" = en ]; then card=820; else card=795; fi
    shot "hero-$lang-$theme" 1000 "sites=hyatt,united,amex&asked=1&masked=0&lang=$lang&theme=$theme"
    shot "united-$lang-$theme" "$card" "sites=united&asked=1&masked=0&lang=$lang&theme=$theme"
    shot "united-masked-$lang-$theme" "$card" "sites=united&asked=1&masked=1&lang=$lang&theme=$theme"
  done
done
