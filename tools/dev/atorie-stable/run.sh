#!/bin/bash
# Runs the editor for real work from its own checkout, apart from the one being developed, so
# development never reloads the page someone is designing in (docs/07 §9). It keeps the address
# (`portfor openfigma 2`) and the Companion's data folder the work has always had, so documents,
# threads, and settings stay. With a commit, it moves the checkout there first:
#
#   tools/dev/atorie-stable/run.sh [commit]
set -euo pipefail
stable="${ATORIE_STABLE:-$HOME/Dev/openfigma-stable}"
host="${ATORIE_STABLE_HOST:-$("$(dirname "$0")/../tailnet-host.sh")}"
port="$(portfor openfigma 2)"
log="${XDG_STATE_HOME:-$HOME/.local/state}/atorie-stable.log"
export PATH="$HOME/.bun/bin:$PATH"

# Only this checkout's processes: the development checkout runs its own beside it.
for pid in $(pgrep -f "vite --port $port" || true); do kill "$pid" || true; done
sleep 2
for pid in $(pgrep -f "packages/(mcp|threads)/src/(index|main).ts" || true); do
  [ "$(readlink "/proc/$pid/cwd" 2>/dev/null)" = "$stable" ] && kill "$pid" || true
done
sleep 1

if [ -n "${1:-}" ]; then
  git -C "$stable" fetch -q "$(git rev-parse --show-toplevel 2>/dev/null || echo "$HOME/Dev/openfigma")" "$1" || true
  GIT_LFS_SKIP_SMUDGE=1 git -C "$stable" checkout -q --detach "$1"
  (cd "$stable" && bun install >/dev/null && NODE_OPTIONS=--max-old-space-size=4800 bun run build:packages >/dev/null)
fi

mkdir -p "$(dirname "$log")"
cd "$stable"
# A commit from before the rename reads the old name of the origin.
ATORIE_DEV_PUBLIC_ORIGIN="https://$host:$port" OPENFIGMA_DEV_PUBLIC_ORIGIN="https://$host:$port" \
  __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS="$host" \
  setsid nohup bunx vite --port "$port" --strictPort >"$log" 2>&1 </dev/null &
for _ in $(seq 1 60); do
  code=$(curl -s -o /dev/null -w "%{http_code}" "http://127.0.0.1:$port/" || true)
  [ "$code" = 200 ] && break
  sleep 2
done
echo "stable $(git -C "$stable" log --oneline -1) on https://$host:$port (http $code)"
