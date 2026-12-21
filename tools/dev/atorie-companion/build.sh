#!/bin/bash
# Builds the Companion people run on their own computer, as one executable that opens an editor
# and pairs with it (docs/07 §9, 6-1, and §9.1), and puts it where it can be downloaded:
#
#   tools/dev/atorie-companion/build.sh          for the stable editor on this machine, served
#       by it at https://<host>:<port>/downloads/atorie-companion.exe and atorie-companion-mac
#   tools/dev/atorie-companion/build.sh cloud    for Atorie's Cloud at https://atorie.ssk.yt,
#       built from this checkout with the editor's MCP server inside (build.ts), and served by
#       this checkout's development server under the same /downloads/ names
set -euo pipefail
repo="$(cd "$(dirname "$0")/../../.." && pwd)"
export PATH="$HOME/.bun/bin:$PATH"
# The downloads are built files, never committed (the exclude list is shared by every worktree).
exclude="$(git -C "$repo" rev-parse --git-common-dir)/info/exclude"
grep -qx '/public/downloads/' "$exclude" 2>/dev/null || echo '/public/downloads/' >>"$exclude"
targets="windows-x64:atorie-companion.exe darwin-arm64:atorie-companion-mac"

if [ "${1:-}" = "cloud" ]; then
  out="$repo/public/downloads"
  mkdir -p "$out"
  # The Companion takes the MCP server as built (packages/mcp/dist), so that is built first.
  (cd "$repo/packages/mcp" && bun run build >/dev/null)
  for target in $targets; do
    bun "$repo/tools/dev/atorie-companion/build.ts" "${ATORIE_CLOUD_URL:-https://atorie.ssk.yt}" \
      "bun-${target%%:*}" "$out/${target#*:}"
  done
  ls -la "$out"
  exit 0
fi

stable="${ATORIE_STABLE:-$HOME/Dev/openfigma-stable}"
host="${ATORIE_STABLE_HOST:-$("$repo/tools/dev/tailnet-host.sh")}"
editor="https://$host:$(portfor openfigma 2)"
out="$stable/public/downloads"
mkdir -p "$out"
for target in $targets; do
  bun build "$stable/packages/threads/src/main.ts" --compile --target="bun-${target%%:*}" \
    --define "process.env.ATORIE_EDITOR_URL=\"$editor\"" --outfile "$out/${target#*:}" >/dev/null
done
ls -la "$out"
