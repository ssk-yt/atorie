#!/bin/bash
# Prints this machine's name on its tailnet (`<machine>.<tailnet>.ts.net`), which the scripts here
# ask Tailscale for rather than keep in the repository.
set -euo pipefail
name="$(tailscale status --json | jq -r '.Self.DNSName')"
name="${name%.}"
if [ -z "$name" ] || [ "$name" = "null" ]; then
  echo "tailnet-host: Tailscale gave no name for this machine; is it connected?" >&2
  exit 1
fi
echo "$name"
