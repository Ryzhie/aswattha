#!/bin/bash
# Cut an Aswattha release from origin/main: bump versions, build the AppImage in
# a Debian 12 container, tag, publish the GitHub release, and install it for
# the local user.
#
# Usage: packaging/scripts/release.sh <version> [notes-file]
#   e.g. packaging/scripts/release.sh 0.1.1 packaging/release-notes/v0.1.1.md
#
# Notes: if no notes-file is given, a short auto-generated body names the
# commit and the AppImage asset. Keep the notes honest about what the build
# contains (list features that are NOT in it yet when relevant).
set -euo pipefail

VERSION="${1:?usage: release.sh <version> [notes-file]}"
NOTES_FILE="${2:-}"
TAG="v${VERSION}"
REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
REPO="Ryzhie/aswattha"
cd "$REPO_ROOT"

git fetch origin
git checkout main
git pull --ff-only origin main

# Bump the app version everywhere the bundle name and PKGBUILD read it.
sed -i -E "s/\"version\": \"[^\"]+\"/\"version\": \"${VERSION}\"/" apps/desktop/src-tauri/tauri.conf.json
sed -i -E "s/\"version\": \"[^\"]+\"/\"version\": \"${VERSION}\"/" apps/desktop/package.json
sed -i -E "s/^version = \"[^\"]+\"/version = \"${VERSION}\"/" apps/desktop/src-tauri/Cargo.toml
sed -i -E "s/^pkgver=.*/pkgver=${VERSION}/" packaging/arch/PKGBUILD
cargo metadata --manifest-path apps/desktop/src-tauri/Cargo.toml --format-version 1 >/dev/null

if ! git diff --quiet; then
  git add apps/desktop/src-tauri/tauri.conf.json apps/desktop/package.json \
    apps/desktop/src-tauri/Cargo.toml apps/desktop/src-tauri/Cargo.lock \
    packaging/arch/PKGBUILD
  git commit -m "Release v${VERSION}"
  git push origin main
fi
COMMIT="$(git rev-parse HEAD)"

OUTDIR="$REPO_ROOT/release-out"
mkdir -p "$OUTDIR"
packaging/scripts/build-in-debian.sh "$COMMIT" "$OUTDIR"
NAME="aswattha-${VERSION}-x86_64.AppImage"
SHA="$(cd "$OUTDIR" && sha256sum "$NAME" | awk '{print $1}')"

if [ -n "$NOTES_FILE" ]; then
  NOTES="$NOTES_FILE"
else
  NOTES="$OUTDIR/release-notes-${TAG}.md"
  cat > "$NOTES" <<EOF
Aswattha ${TAG} — AppImage for x86_64 Linux.

Built from commit \`${COMMIT}\` in a Debian 12 container (glibc 2.36 baseline).
WebKitGTK and GTK 3 are bundled; WebGL 2.0 is verified against this bundle on Arch Linux.

SHA-256: \`${SHA}\`

Install: download \`${NAME}\`, \`chmod +x\`, run it. Arch users can also build from source with \`packaging/arch/PKGBUILD\`.
EOF
fi

git tag -a "$TAG" -m "Aswattha ${TAG}" "$COMMIT" 2>/dev/null || true
git push origin "refs/tags/${TAG}"

if ! gh release view "$TAG" -R "$REPO" >/dev/null 2>&1; then
  gh release create "$TAG" -R "$REPO" --verify-tag --title "Aswattha ${TAG}" \
    --notes-file "$NOTES" "$OUTDIR/$NAME" "$OUTDIR/$NAME.sha256"
else
  gh release upload "$TAG" -R "$REPO" --clobber "$OUTDIR/$NAME" "$OUTDIR/$NAME.sha256"
fi

# Install the new build for the local user (AppImageLauncher-managed folder;
# ~/Applications/Aswattha.AppImage stays a symlink so AppImageLauncher does not
# move it on launch).
mkdir -p "$HOME/Applications/appimage"
install -m755 "$OUTDIR/$NAME" "$HOME/Applications/appimage/$NAME"
ln -sfn "$HOME/Applications/appimage/$NAME" "$HOME/Applications/Aswattha.AppImage"

# The launcher keeps copies of the old picture under a hash name
# (appimagekit_*aswattha*.png) — refresh them so the dock and menu show the
# icon of the build just installed.
"$REPO_ROOT/packaging/scripts/refresh-icons.sh"
echo "released ${TAG}: $(gh release view "$TAG" -R "$REPO" --json url --jq .url)"
echo "installed: $HOME/Applications/Aswattha.AppImage -> $HOME/Applications/appimage/$NAME"
