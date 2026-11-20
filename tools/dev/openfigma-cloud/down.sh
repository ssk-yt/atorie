#!/bin/bash
# Stops this fork's Cloud and takes down its two tailnet ports; the data volumes stay.
set -euo pipefail
cd "$(dirname "$0")"
docker compose --env-file "$HOME/.config/openfigma/cloud.env" down
tailscale serve --https 28496 off >/dev/null || true
tailscale serve --https 28497 off >/dev/null || true
