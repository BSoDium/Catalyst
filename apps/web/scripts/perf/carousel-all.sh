#!/usr/bin/env bash
# The three carousels of /dev/trip-cards (a phone-width one, a mid one, a wide one) at a CPU throttle: `scripts/perf/carousel-all.sh LABEL [THROTTLE]`
cd "$(dirname "$0")/../.."
for r in 0 1 2; do node scripts/perf/carousel.mjs --label "$1-rail$r" --throttle "${2:-4}" --rail $r 2>&1 | grep -E "^==|main frame|rAF|FireAnim|UpdateLayoutTree|Layout |Paint |Commit|Raster"; done
