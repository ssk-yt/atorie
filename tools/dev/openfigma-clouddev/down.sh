#!/bin/bash
# Stops the dev Cloud: its server, then its services; the data volumes stay.
set -euo pipefail
cd "$(dirname "$0")"
for pid in $(ss -ltnp 2>/dev/null | awk '$4 == "127.0.0.1:21736"' | grep -o 'pid=[0-9]*' | cut -d= -f2); do kill "$pid"; done
docker compose --env-file "$HOME/.config/openfigma/clouddev.env" down
