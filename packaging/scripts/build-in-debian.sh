#!/bin/bash
# Build the Aswattha AppImage inside a Debian 12 container (glibc 2.36 baseline).
# Tauri's AppImage bundler does not produce an AppImage on Arch (linuxdeploy
# fails silently and leaves only the AppDir), so the release artifact is built
# here instead.
#
# Usage: packaging/scripts/build-in-debian.sh [git-ref] [output-dir]
#   git-ref     commit/tag/branch to archive (default: HEAD)
#   output-dir  where aswattha-<version>-x86_64.AppImage and its .sha256 land
#               (default: ./release-out)
set -euo pipefail

REF="${1:-HEAD}"
REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUTDIR="${2:-$REPO_ROOT/release-out}"
mkdir -p "$OUTDIR"
OUTDIR="$(cd "$OUTDIR" && pwd)"

WORK="$(mktemp -d "${TMPDIR:-/tmp}/aswattha-appimage.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/ctx"
git -C "$REPO_ROOT" archive --format=tar "$REF" | tar -x -C "$WORK/ctx"

docker run --rm \
  -v "$WORK/ctx:/src:ro" \
  -v "$OUTDIR:/out" \
  -e APPIMAGE_EXTRACT_AND_RUN=1 \
  debian:12 bash -euxc '
    export DEBIAN_FRONTEND=noninteractive
    apt-get update
    apt-get install -y --no-install-recommends \
      ca-certificates curl xz-utils file build-essential pkg-config git \
      libwebkit2gtk-4.1-dev libgtk-3-dev libsoup-3.0-dev librsvg2-dev \
      patchelf libssl-dev libfuse2 desktop-file-utils
    curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
    apt-get install -y --no-install-recommends nodejs
    npm install -g pnpm@12.25.1
    curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain stable
    export PATH="/root/.cargo/bin:$PATH"
    cp -a /src /build
    cd /build/apps/desktop
    pnpm install --frozen-lockfile --ignore-scripts
    cd src-tauri
    pnpm dlx @tauri-apps/cli@2.12.6 build --bundles appimage
    cp target/release/bundle/appimage/*.AppImage /out/
'

BUILT="$(ls -t "$OUTDIR"/Aswattha_*_amd64.AppImage | head -1)"
VERSION="$(basename "$BUILT" | sed -E 's/^Aswattha_(.*)_amd64\.AppImage$/\1/')"
NAME="aswattha-${VERSION}-x86_64.AppImage"
mv "$BUILT" "$OUTDIR/$NAME"
(cd "$OUTDIR" && sha256sum "$NAME" > "$NAME.sha256")
echo "built: $OUTDIR/$NAME"
