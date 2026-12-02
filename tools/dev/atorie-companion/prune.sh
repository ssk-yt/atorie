#!/bin/bash
# Deletes the Companion's old builds from the R2 bucket `atorie-releases` (docs/07 §9.1): each
# build is about 230MB and the free tier holds 10GB. The newest builds stay, so a release can be
# taken back to one of them, and so does the build the manifest names, whatever its age.
#
#   tools/dev/atorie-companion/prune.sh [builds to keep, default 3] [--dry-run]
set -euo pipefail
repo="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
config="$HOME/.config/atorie"
bucket=atorie-releases
keep="${1:-3}"
dry="${2:-}"
export PATH="$HOME/.bun/bin:$PATH"
set -a
. "$config/cloudflare.env"
set +a

current=$(curl -fsS https://atorie.ssk.yt/downloads/companion.json |
  python3 -I -c 'import json, sys; print(json.loads(json.load(sys.stdin)["payload"])["build"])')

# Every object under companion/<build>/, page by page, then the builds past the newest `keep`.
old=$(python3 -I - "$CLOUDFLARE_ACCOUNT_ID" "$bucket" "$keep" "$current" <<'PY'
import json, os, sys, urllib.parse, urllib.request
account, bucket, keep, current = sys.argv[1], sys.argv[2], int(sys.argv[3]), sys.argv[4]
token = os.environ["CLOUDFLARE_API_TOKEN"]
keys, cursor = [], None
while True:
    query = {"prefix": "companion/", "per_page": "1000"}
    if cursor:
        query["cursor"] = cursor
    url = (f"https://api.cloudflare.com/client/v4/accounts/{account}/r2/buckets/{bucket}/objects?"
           + urllib.parse.urlencode(query))
    request = urllib.request.Request(url, headers={"Authorization": f"Bearer {token}"})
    with urllib.request.urlopen(request) as response:
        answer = json.load(response)
    if not answer.get("success"):
        sys.exit(f"listing failed: {answer.get('errors')}")
    keys += [entry["key"] for entry in answer["result"]]
    cursor = (answer.get("result_info") or {}).get("cursor")
    if not cursor or not (answer.get("result_info") or {}).get("is_truncated"):
        break
# Builds are named by when they were made (ISO 8601), so they sort by age.
builds = sorted({key.split("/")[1] for key in keys if key.count("/") == 2}, reverse=True)
kept = set(builds[:keep]) | {current}
for key in keys:
    if key.count("/") == 2 and key.split("/")[1] not in kept:
        print(key)
PY
)

if [ -z "$old" ]; then
  echo "nothing to prune (keeping $keep builds and $current)"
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
