#!/bin/bash
# Starts this fork's Cloud (docs/07 §6, 3-1): the containers, and the two tailnet HTTPS ports.
# The secrets live outside the repository, in ~/.config/atorie/cloud.env; the first run writes them.
set -euo pipefail
cd "$(dirname "$0")"
env_file="$HOME/.config/atorie/cloud.env"
if [ ! -f "$env_file" ]; then
  mkdir -p "$(dirname "$env_file")"
  umask 077
  {
    echo "BETTER_AUTH_SECRET=$(openssl rand -hex 32)"
    echo "POSTGRES_PASSWORD=$(openssl rand -hex 16)"
    echo "S3_SECRET_ACCESS_KEY=$(openssl rand -hex 24)"
  } > "$env_file"
fi
set -a; . "$env_file"; set +a
# This fork's editor, which the server serves; built once, then by site.sh after changes.
[ -f site/index.html ] || ./site.sh
# The object store's credentials file, with the secret filled in; never committed.
envsubst < s3.json.template > s3.json
chmod 600 s3.json
# The server's settings, with this machine's tailnet name filled in; never committed either.
host="$(../tailnet-host.sh)"
TAILNET_HOST="$host" envsubst '$TAILNET_HOST' < openfigma-cloud.toml.template > openfigma-cloud.toml
docker compose --env-file "$env_file" up -d
# Ports named on purpose: never `tailscale serve reset`, never a bare --bg (see ~/Dev/PORTS.md).
tailscale serve --bg --https 28496 http://127.0.0.1:28496 >/dev/null
tailscale serve --bg --https 28497 http://127.0.0.1:28497 >/dev/null
for i in $(seq 1 60); do
  if curl -fsS http://127.0.0.1:28496/ready >/dev/null 2>&1; then
    echo "Cloud is up: https://$host:28496 (mail: http://127.0.0.1:28498)"
    exit 0
  fi
  sleep 2
done
echo "Cloud did not get ready; see: docker compose logs openpencil" >&2
exit 1
