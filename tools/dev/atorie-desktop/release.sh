#!/bin/bash
# Publishes the desktop app a `Fork desktop build` run made (docs/07 §9.1): takes its artifacts,
# signs each for the updater with the key in ~/.config/atorie/desktop-updater.key (which never
# leaves this machine), puts them in the R2 bucket `atorie-releases` under desktop/<version>/,
# and last the feed every installed app reads, desktop/latest.json. The Worker serves them at
# https://atorie.ssk.yt/downloads/. A version is published once: raise it in
# desktop/tauri.atorie.conf.json for the next. Its notes, in notes.json beside this file, go on the
# front page's list (desktop/releases.json) and, unless others are given, to the updater.
#
#   tools/dev/atorie-desktop/release.sh <run id> [notes]
set -euo pipefail
run="${1:?usage: release.sh <run id> [notes]}"
repo="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
config="$HOME/.config/atorie"
bucket=atorie-releases
site=https://atorie.ssk.yt/downloads
export PATH="$HOME/.bun/bin:$PATH"
out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT
set -a
. "$config/cloudflare.env"
set +a

gh run download "$run" -R ssk-yt/atorie -D "$out"
version=$(python3 -I -c 'import json, sys; print(json.load(open(sys.argv[1]))["version"])' \
  "$repo/desktop/tauri.atorie.conf.json")

python3 -I "$repo/tools/dev/atorie-desktop/releases.py" check "$version"
notes="${2:-$(python3 -I "$repo/tools/dev/atorie-desktop/releases.py" text "$version")}"

# Published already, or older than what is: the updater would offer nothing, or go back.
published=$(curl -fsS "$site/desktop/latest.json" 2>/dev/null |
  python3 -I -c 'import json, sys; print(json.load(sys.stdin)["version"])' 2>/dev/null || true)
if [ -n "$published" ] && [ "$(printf '%s\n%s\n' "$published" "$version" | sort -V | tail -1)" != "$version" -o "$published" = "$version" ]; then
  echo "version $version is not newer than the published $published: raise it in desktop/tauri.atorie.conf.json" >&2
  exit 1
fi

# Each platform the run built, as the updater names it, and the name a first download takes.
entries=()
uploads=()
add() { # platform file first-download-name
  local file="$1" platform="$2" first="$3"
  local name
  name=$(basename "$file")
  bunx tauri signer sign -f "$config/desktop-updater.key" -p "" --app-version "$version" "$file" >/dev/null
  entries+=("$platform" "$(cat "$file.sig")" "$site/desktop/$version/$name")
  uploads+=("$file:desktop/$version/$name" "$file:$first")
}
for file in "$out"/desktop-windows/*-setup.exe; do
  [ -e "$file" ] && add "$file" windows-x86_64 atorie-setup.exe
done
for file in "$out"/desktop-mac/*.app.tar.gz; do
  [ -e "$file" ] && add "$file" darwin-aarch64 atorie-mac.app.tar.gz
done
# What a Mac installs from; its updates take the bundle above.
mac=()
for file in "$out"/desktop-mac/*.dmg; do
  [ -e "$file" ] || continue
  mac=("$file")
  uploads+=("$file:desktop/$version/$(basename "$file")" "$file:atorie-mac.dmg")
done
if [ "${#entries[@]}" -eq 0 ]; then
  echo "run $run has no desktop builds" >&2
  exit 1
fi

python3 -I - "$version" "$notes" "${entries[@]}" >"$out/latest.json" <<'PY'
import datetime, json, sys
version, notes, rest = sys.argv[1], sys.argv[2], sys.argv[3:]
platforms = {}
for index in range(0, len(rest), 3):
    platform, signature, url = rest[index:index + 3]
    platforms[platform] = {"signature": signature, "url": url}
now = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
print(json.dumps({"version": version, "notes": notes, "pub_date": now, "platforms": platforms}))
PY

put() { # file key content-type
  (cd "$repo/packages/cloud/deploy/atorie" &&
    bunx wrangler r2 object put "$bucket/$2" --file "$1" --content-type "$3" --remote >/dev/null)
}
for upload in "${uploads[@]}"; do
  put "${upload%%:*}" "${upload#*:}" application/octet-stream
done
# The front page's list, before the apps hear of the version. A list that cannot be read, other than
# one never written, stops here rather than being replaced by a shorter one.
status=$(curl -sS -o "$out/published.json" -w '%{http_code}' "$site/desktop/releases.json")
case "$status" in
  200) ;;
  404) echo '[]' >"$out/published.json" ;;
  *) echo "could not read $site/desktop/releases.json ($status)" >&2; exit 1 ;;
esac
for file in "$out"/desktop-windows/*-setup.exe; do
  [ -e "$file" ] || continue
  python3 -I "$repo/tools/dev/atorie-desktop/releases.py" add "$version" \
    "$(TZ=Asia/Tokyo date +%F)" "$file" "$out/published.json" "${mac[@]}" >"$out/releases.json"
  put "$out/releases.json" desktop/releases.json application/json
done
# Last, so no app is told of a version before its files are there.
put "$out/latest.json" desktop/latest.json application/json
echo "published desktop $version ($(python3 -I -c 'import json, sys; print(", ".join(json.load(open(sys.argv[1]))["platforms"]))' "$out/latest.json"))"

PRUNE_PREFIX=desktop PRUNE_FEED=desktop/latest.json PRUNE_FIELD=version \
  "$repo/tools/dev/atorie-companion/prune.sh"
