#!/usr/bin/env bash
# Rebuild artifacts/aswattha_blood.wasm from blood/lib.blood.
#
# Requires Blood 0.0.26 (pinned; installed under ~/.blood/bin/blood or $BLOOD)
# and clang + wasm-ld. Normal `cargo build` never runs this: the artifact is
# checked in and embedded by aswattha-blood. If the artifact is absent,
# aswattha-blood still compiles and aswattha-core falls back to Rust at runtime.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BLOOD="${BLOOD:-$HOME/.blood/bin/blood}"

if [ ! -x "$BLOOD" ]; then
    echo "error: Blood 0.0.26 not found at $BLOOD (set BLOOD=... or install ~/.blood)" >&2
    exit 1
fi
VERSION="$("$BLOOD" --version 2>&1)"
if ! printf '%s' "$VERSION" | grep -q '0\.0\.26'; then
    echo "error: aswattha-blood is pinned to Blood 0.0.26; found: $VERSION" >&2
    exit 1
fi

cd "$ROOT/blood"
"$BLOOD" check
"$BLOOD" test

CC_WRAPPER="$ROOT/scripts/blood-cc"
chmod +x "$CC_WRAPPER"
BLOOD_CC="${BLOOD_CC:-$CC_WRAPPER}" "$BLOOD" build \
    --target wasm32-unknown-unknown \
    --emit cdylib \
    -o "$ROOT/artifacts/aswattha_blood.wasm"

ls -l "$ROOT/artifacts/aswattha_blood.wasm"
sha256sum "$ROOT/artifacts/aswattha_blood.wasm"
