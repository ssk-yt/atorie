#!/bin/bash
# Deletes old builds from the R2 bucket `atorie-releases` (docs/07 §9.1): a Companion build is
# about 230MB and the free tier holds 10GB. The newest builds stay, so a release can be taken
# back to one of them, and so does the build the update feed names, whatever its age. Builds sit
# in folders under a prefix, one per build (`companion/<time>/`, `desktop/<version>/`).
#
#   tools/dev/atorie-companion/prune.sh [builds to keep, default 3] [--dry-run]
#   PRUNE_PREFIX=desktop PRUNE_FEED=desktop/latest.json PRUNE_FIELD=version prune.sh …
set -euo pipefail
repo="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
config="$HOME/.config/atorie"
bucket=atorie-releases
keep="${1:-3}"
dry="${2:-}"
prefix="${PRUNE_PREFIX:-companion}"
feed="${PRUNE_FEED:-companion.json}"
field="${PRUNE_FIELD:-build}"
export PATH="$HOME/.bun/bin:$PATH"
set -a
. "$config/cloudflare.env"
set +a

# The build the feed names: the Companion's is signed inside a payload, the desktop's is plain.
current=$(curl -fsS "https://atorie.ssk.yt/downloads/$feed" | python3 -I -c '
import json, sys
feed = json.load(sys.stdin)
feed = json.loads(feed["payload"]) if "payload" in feed else feed
print(feed[sys.argv[1]])' "$field")

# Every object under the prefix, page by page, then the builds past the newest `keep` uploaded.
old=$(python3 -I - "$CLOUDFLARE_ACCOUNT_ID" "$bucket" "$keep" "$current" "$prefix/" <<'PY'
import json, os, sys, urllib.parse, urllib.request
account, bucket, keep, current, prefix = sys.argv[1:6]
keep = int(keep)
token = os.environ["CLOUDFLARE_API_TOKEN"]
objects, cursor = [], None
while True:
    query = {"prefix": prefix, "per_page": "1000"}
    if cursor:
        query["cursor"] = cursor
    url = (f"https://api.cloudflare.com/client/v4/accounts/{account}/r2/buckets/{bucket}/objects?"
           + urllib.parse.urlencode(query))
    request = urllib.request.Request(url, headers={"Authorization": f"Bearer {token}"})
    with urllib.request.urlopen(request) as response:
        answer = json.load(response)
    if not answer.get("success"):
        sys.exit(f"listing failed: {answer.get('errors')}")
    objects += answer["result"]
    info = answer.get("result_info") or {}
    cursor = info.get("cursor")
    if not cursor or not info.get("is_truncated"):
        break
# Only what sits in a build's folder; a feed beside them (`desktop/latest.json`) is not a build.
foldered = [entry for entry in objects if entry["key"].count("/") == 2]
newest = {}
for entry in foldered:
    build = entry["key"].split("/")[1]
    newest[build] = max(newest.get(build, ""), entry.get("last_modified", ""))
builds = sorted(newest, key=lambda build: newest[build], reverse=True)
kept = set(builds[:keep]) | {current}
for entry in foldered:
    if entry["key"].split("/")[1] not in kept:
        print(entry["key"])
PY
)

if [ -z "$old" ]; then
  echo "nothing to prune under $prefix/ (keeping $keep builds and $current)"
  exit 0
fi
while IFS= read -r key; do
  if [ "$dry" = "--dry-run" ]; then
    echo "would delete $key"
    continue
  fi
  (cd "$repo/packages/cloud/deploy/atorie" &&
    bunx wrangler r2 object delete "$bucket/$key" --remote >/dev/null)
  echo "deleted $key"
done <<<"$old"
