#!/bin/bash
# Builds the Companion for Atorie's Cloud and publishes it where every Companion looks for a newer
# build (docs/07 §9.1, packages/threads/src/server/self-update.ts): the R2 bucket `atorie-releases`,
# which the Worker serves at https://atorie.ssk.yt/downloads/. The manifest is signed with the key
# in ~/.config/atorie/companion-signing.pem, which never leaves this machine.
#
#   tools/dev/atorie-companion/release.sh
set -euo pipefail
repo="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
config="$HOME/.config/atorie"
editor="${ATORIE_CLOUD_URL:-https://atorie.ssk.yt}"
bucket=atorie-releases
build="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT
export PATH="$HOME/.bun/bin:$PATH"
set -a
. "$config/cloudflare.env"
set +a

# The Companion takes the MCP server as built (packages/mcp/dist), so that is built first.
(cd "$repo/packages/mcp" && bun run build >/dev/null)

# Each build target, as the Companion names its own (`${process.platform}-${process.arch}`), and
# the name a first download takes.
targets="win32-x64:bun-windows-x64:atorie-companion.exe darwin-arm64:bun-darwin-arm64:atorie-companion-mac"
files=()
for entry in $targets; do
  IFS=: read -r key bunTarget name <<<"$entry"
  bun "$repo/tools/dev/atorie-companion/build.ts" "$editor" "$bunTarget" "$out/$name" "$build"
  sha=$(sha256sum "$out/$name" | cut -d' ' -f1)
  size=$(stat -c %s "$out/$name")
  files+=("\"$key\":{\"path\":\"/downloads/companion/$build/$name\",\"sha256\":\"$sha\",\"size\":$size}")
done
payload="{\"build\":\"$build\",\"files\":{$(IFS=,; echo "${files[*]}")}}"
printf '%s' "$payload" >"$out/payload.json"
signature=$(openssl pkeyutl -sign -rawin -inkey "$config/companion-signing.pem" -in "$out/payload.json" | base64 -w0)
python3 -I -c 'import json, sys; print(json.dumps({"payload": sys.argv[1], "signature": sys.argv[2]}))' \
  "$payload" "$signature" >"$out/companion.json"

put() { # key file content-type
  (cd "$repo/packages/cloud/deploy/atorie" &&
    bunx wrangler r2 object put "$bucket/$1" --file "$2" --content-type "$3" --remote >/dev/null)
}
for entry in $targets; do
  IFS=: read -r _ _ name <<<"$entry"
  put "companion/$build/$name" "$out/$name" application/octet-stream
  # The name a first download takes, always the newest.
  put "$name" "$out/$name" application/octet-stream
done
# Last, so no Companion is told of a build before its files are there.
put companion.json "$out/companion.json" application/json
echo "published Companion $build"
# The builds before the newest few go: R2's free tier holds about 40 of them.
"$repo/tools/dev/atorie-companion/prune.sh"
