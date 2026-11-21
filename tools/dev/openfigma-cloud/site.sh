#!/bin/bash
# Builds this fork's editor as Cloud serves it, and puts it where the server reads it (./site),
# so viewers open a share link in this fork's editor rather than upstream's (docs/07 §6, 3-2).
# Copied rather than mounted from dist-cloud: a build empties that folder, and the container would
# keep the old one.
set -euo pipefail
cd "$(dirname "$0")"
root="$(git rev-parse --show-toplevel)"
(cd "$root" && bun run build:cloud)
mkdir -p site
rsync -a --delete "$root/dist-cloud/" site/
echo "Site updated; the server reads it on the next request."
