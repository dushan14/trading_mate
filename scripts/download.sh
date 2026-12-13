#!/usr/bin/env bash
# Downloads 1-minute NASDAQ 100 CFD candles (Dukascopy USATECH.IDX/USD, bid
# price, with tick volume) into data/raw. Run this in the Mac's own Terminal:
#
#   pnpm download                       # last 2 years up to today
#   pnpm download 2025-01-01 2025-06-30
#
# Then: pnpm days
set -euo pipefail
cd "$(dirname "$0")/.."

FROM="${1:-$(date -v-2y +%Y-%m-%d 2>/dev/null || date -d '2 years ago' +%Y-%m-%d)}"
TO="${2:-$(date +%Y-%m-%d)}"
mkdir -p data/raw

echo "Downloading USATECH.IDX/USD 1-minute candles, $FROM → $TO ..."
pnpm dlx dukascopy-node@1 \
  -i usatechidxusd -from "$FROM" -to "$TO" \
  -t m1 -p bid -v -f csv \
  -dir data/raw -fn "usatech_m1_${FROM}_${TO}" \
  -bs 5 -bp 1500 -r 5 -rp 2000 \
  -ch -chpath data/.dukascopy-cache

echo "Done. Next: pnpm days"
