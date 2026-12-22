#!/bin/bash
# Deploys Atorie's Cloud to Cloudflare (docs/07 §9.1): builds the packages and the site, migrates
# Neon, and deploys the Worker at atorie.ssk.yt with its secrets. The secrets stay outside the
# repository, in ~/.config/atorie/: cloudflare.env (the deploy token and account), neon.env (the
# direct connection string), and worker-secrets.json (the Worker's secrets). The build is heavy:
# stop the dev server first on asus (docs/dev-machine.md).
#
#   tools/dev/atorie-cloud/deploy.sh [--skip-build]
set -euo pipefail
root="$(git rev-parse --show-toplevel)"
config="$HOME/.config/atorie"
deploy="$root/packages/cloud/deploy/atorie"
export PATH="$HOME/.bun/bin:$PATH"
cd "$root"

if [ "${1:-}" != "--skip-build" ]; then
  NODE_OPTIONS=--max-old-space-size=4800 bun run build:packages >/dev/null
  NODE_OPTIONS=--max-old-space-size=4800 bun run build:cloud >/dev/null
fi
# The headers of the files Cloudflare serves without the Worker (wrangler.jsonc).
cp "$deploy/_headers" "$root/dist-cloud/_headers"
# The front page (landing.ts), beside the site the build makes.
rm -rf "$root/dist-cloud/download"
cp -r "$deploy/download" "$root/dist-cloud/download"
# The Companion's executables (tools/dev/atorie-companion/build.sh cloud) sit in public/ for the
# development server; the build copies them along, and each is past what a Worker's file may be.
rm -rf "$root/dist-cloud/downloads"

# The Worker never migrates: the database takes the new migrations before the code that needs them.
(
  set -a
  . "$config/neon.env"
  set +a
  eval "$(python3 -I -c "
import json, shlex
d = json.load(open('$config/worker-secrets.json'))
print('\n'.join(f'export {k}={shlex.quote(v)}' for k, v in d.items()))")"
  OPENPENCIL_CLOUD_CONFIG="$deploy/openpencil-cloud.toml" bun --filter @open-pencil/cloud migrate
)

(
  set -a
  . "$config/cloudflare.env"
  set +a
  cd "$deploy"
  bunx wrangler deploy --assets "$root/dist-cloud" --secrets-file "$config/worker-secrets.json"
)
curl -fsS https://atorie.ssk.yt/ready && echo
