#!/bin/bash
# Builds the Companion people run on their own computer, as one executable that pairs with the
# stable editor (docs/07 §9, 6-1), and puts it where the stable editor serves it:
#   https://<host>:<port>/downloads/openfigma-companion.exe (Windows) and openfigma-companion-mac
#
#   tools/dev/openfigma-companion/build.sh
set -euo pipefail
repo="$(cd "$(dirname "$0")/../../.." && pwd)"
stable="${OPENFIGMA_STABLE:-$HOME/Dev/openfigma-stable}"
host="${OPENFIGMA_STABLE_HOST:-host.example.ts.net}"
editor="https://$host:$(portfor openfigma 2)"
out="$stable/public/downloads"
export PATH="$HOME/.bun/bin:$PATH"

mkdir -p "$out"
# The downloads are built files, never committed (the exclude list is shared by every worktree).
exclude="$(git -C "$repo" rev-parse --git-common-dir)/info/exclude"
grep -qx '/public/downloads/' "$exclude" 2>/dev/null || echo '/public/downloads/' >>"$exclude"

for target in windows-x64:openfigma-companion.exe darwin-arm64:openfigma-companion-mac; do
  bun build "$stable/packages/threads/src/main.ts" --compile --target="bun-${target%%:*}" \
    --define "process.env.OPENFIGMA_EDITOR_URL=\"$editor\"" --outfile "$out/${target#*:}" >/dev/null
done
ls -la "$out"
