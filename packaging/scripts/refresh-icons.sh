#!/bin/bash
# Refresh the icon files the desktop launcher reads after a release. The
# AppImageLauncher copies an AppImage's icon into the user's hicolor theme under
# a hash name (appimagekit_<hash>_aswattha-desktop.png) the first time it is
# launched, so a new build keeps its old picture until every copy is rewritten.
# release.sh calls this after installing; safe to run by hand any time.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SRC="${1:-$REPO_ROOT/apps/desktop/src-tauri/icons}"
HICOLOR="${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor"

if [ ! -d "$SRC" ]; then
  echo "icons: no source folder at $SRC — skipped"
  exit 0
fi
if [ ! -d "$HICOLOR" ]; then
  echo "icons: no icon theme at $HICOLOR — skipped"
  exit 0
fi

# hicolor size folder ← the master that fits it (256x256@2 is the 512 master).
declare -A SIZE_MAP=(
  [16x16]=16x16
  [22x22]=22x22
  [24x24]=24x24
  [32x32]=32x32
  [48x48]=48x48
  [64x64]=64x64
  [128x128]=128x128
  [256x256]=256x256
  [256x256@2]=512x512
  [512x512]=512x512
  [1024x1024]=1024x1024
)

copied=0
for dir in "${!SIZE_MAP[@]}"; do
  master="$SRC/${SIZE_MAP[$dir]}.png"
  target="$HICOLOR/$dir/apps"
  [ -f "$master" ] || continue
  [ -d "$target" ] || continue
  install -Dm644 "$master" "$target/aswattha.png"
  copied=$((copied + 1))
  for f in "$target"/appimagekit_*aswattha*.png; do
    [ -e "$f" ] || continue
    install -m644 "$master" "$f"
    copied=$((copied + 1))
  done
done

if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -f -t "$HICOLOR" >/dev/null 2>&1 || true
fi
echo "icons: refreshed $copied files under $HICOLOR"
