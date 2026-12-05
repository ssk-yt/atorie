#!/bin/bash
# Runs copy-from-asus.ts with the secrets of both Clouds from ~/.config/atorie/ (docs/07 §9.1).
set -euo pipefail
config="$HOME/.config/atorie"
export PATH="$HOME/.bun/bin:$PATH"
R2_ACCESS_KEY_ID="$(set -a; . "$config/r2.env"; printf %s "$S3_ACCESS_KEY_ID")"
R2_SECRET_ACCESS_KEY="$(set -a; . "$config/r2.env"; printf %s "$S3_SECRET_ACCESS_KEY")"
export R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY
set -a
. "$config/cloud.env"
. "$config/neon.env"
set +a
cd "$(dirname "$0")/../../.."
exec bun tools/dev/atorie-cloud/copy-from-asus.ts "$@"
