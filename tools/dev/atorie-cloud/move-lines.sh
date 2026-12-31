#!/bin/bash
# Runs move-lines.ts with Atorie's Cloud configuration and secrets, as deploy.sh takes them.
set -euo pipefail
root="$(git rev-parse --show-toplevel)"
config="$HOME/.config/atorie"
export PATH="$HOME/.bun/bin:$PATH"
set -a
. "$config/neon.env"
set +a
eval "$(python3 -I -c "
import json, shlex
d = json.load(open('$config/worker-secrets.json'))
print('\n'.join(f'export {k}={shlex.quote(v)}' for k, v in d.items()))")"
export OPENPENCIL_CLOUD_CONFIG="$root/packages/cloud/deploy/atorie/openpencil-cloud.toml"
cd "$root"
exec bun tools/dev/atorie-cloud/move-lines.ts "$@"
