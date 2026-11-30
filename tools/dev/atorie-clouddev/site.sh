#!/bin/bash
# Builds this checkout's editor and Cloud pages (`bun run build:cloud`) into ./site, which the dev
# Cloud serves for its sign-in and portal pages. Run it after changing them; the server reads the
# new files on the next request.
set -euo pipefail
cd "$(dirname "$0")"
root="$(git rev-parse --show-toplevel)"
export PATH="$HOME/.bun/bin:$PATH"
(cd "$root" && NODE_OPTIONS=--max-old-space-size=4800 bun run build:cloud)
mkdir -p site
rsync -a --delete "$root/dist-cloud/" site/
echo "Site updated; the server reads it on the next request."
