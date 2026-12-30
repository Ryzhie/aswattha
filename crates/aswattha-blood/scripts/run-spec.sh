#!/usr/bin/env bash
# Run the Blood verify.spec model-checking specification (crates/aswattha-blood/spec).
# Requires Blood 0.0.26 (pinned; ~/.blood/bin/blood or $BLOOD). The first run
# fetches the `verify` package (pinned in spec/package.lock).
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

cd "$ROOT/spec"
"$BLOOD" check
"$BLOOD" test
