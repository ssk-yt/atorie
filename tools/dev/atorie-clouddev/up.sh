#!/bin/bash
# Starts the Cloud this fork develops against (docs/07 §10, 7-1): its services in Docker, and the
# server from this checkout's source, which migrates its database on start. The secrets live in
# ~/.config/atorie/clouddev.env; the first run writes them.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
env_file="$HOME/.config/atorie/clouddev.env"
log="${XDG_STATE_HOME:-$HOME/.local/state}/atorie-clouddev.log"
port=21736
export PATH="$HOME/.bun/bin:$PATH"
if [ ! -f "$env_file" ]; then
  mkdir -p "$(dirname "$env_file")"
  (umask 077 && {
    echo "BETTER_AUTH_SECRET=$(openssl rand -hex 32)"
    echo "POSTGRES_PASSWORD=$(openssl rand -hex 16)"
    echo "S3_SECRET_ACCESS_KEY=$(openssl rand -hex 24)"
  } > "$env_file")
fi
set -a; . "$env_file"; set +a
cd "$here"
# The sign-in and portal pages, built once, then by site.sh after changes.
[ -f site/index.html ] || ./site.sh
envsubst < s3.json.template > s3.json
chmod 600 s3.json
# The server's settings, with this machine's tailnet name filled in; never committed either.
TAILNET_HOST="$(../tailnet-host.sh)" envsubst '$TAILNET_HOST' \
  < atorie-clouddev.toml.template > atorie-clouddev.toml
docker compose --env-file "$env_file" up -d --wait postgres seaweedfs mailpit
docker compose --env-file "$env_file" run --rm bucket >/dev/null
mkdir -p "$(dirname "$log")"
cd "$root"
OPENPENCIL_CLOUD_CONFIG="$here/atorie-clouddev.toml" OPENPENCIL_CLOUD_SITE_DIR="$here/site" \
  HOST=127.0.0.1 PORT=$port \
  DATABASE_URL="postgresql://openpencil:$POSTGRES_PASSWORD@127.0.0.1:21739/openpencil" \
  S3_ACCESS_KEY_ID=openpencil \
  setsid nohup bun run --cwd packages/cloud dev >"$log" 2>&1 </dev/null &
for _ in $(seq 1 60); do
  if curl -fsS "http://127.0.0.1:$port/ready" >/dev/null 2>&1; then
    echo "dev Cloud is up: http://127.0.0.1:$port (mail: http://127.0.0.1:21738, log: $log)"
    exit 0
  fi
  sleep 2
done
echo "the dev Cloud did not get ready; see $log" >&2
exit 1
