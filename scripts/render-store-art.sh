#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p output/playwright/store

render() {
    local width="$1" height="$2" path="$3"
    ffmpeg -hide_banner -loglevel error -y -i assets/garden-dawn.webp \
        -vf "scale=$width:$height:force_original_aspect_ratio=increase,crop=$width:$height:(iw-ow)*0.95:(ih-oh)/2" \
        -frames:v 1 -q:v 2 "$path"
}

render 440 280 output/playwright/store/small-promo.jpg
render 1400 560 output/playwright/store/marquee-promo.jpg
render 1200 630 site/share.jpg
