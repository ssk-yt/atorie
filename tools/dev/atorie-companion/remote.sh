#!/bin/bash
# Keeps a Companion on this machine for one account's other devices, as a phone (docs/07 §9.1):
# built from this checkout, run by systemd as `atorie-remote-companion`, and reached only through
# `tailscale serve`, which says whose device asks. Run again, it updates what is there.
#
#   ATORIE_REMOTE_ACCOUNT=<email> tools/dev/atorie-companion/remote.sh    the first time
#   tools/dev/atorie-companion/remote.sh                                  to update it
#
# The account, the address and the token go into the Worker's secrets, outside the repository
# (~/.config/atorie/worker-secrets.json): deploy the Worker after the first time.
set -euo pipefail
repo="$(cd "$(dirname "$0")/../../.." && pwd)"
export PATH="$HOME/.bun/bin:$HOME/.local/bin:$PATH"
name=atorie-remote-companion
port="$(portfor atorie-companion)"
config="$HOME/.config/atorie"
data="$HOME/.local/share/atorie-remote"
settings="$config/remote-companion.env"
editor=https://atorie.ssk.yt

mkdir -p "$data/bin"
chmod 700 "$data"
(cd "$repo/packages/mcp" && bun run build >/dev/null)
bun "$repo/tools/dev/atorie-companion/build.ts" "$editor" bun-linux-x64 "$data/bin/companion.new"
mv "$data/bin/companion.new" "$data/bin/companion"

# Who this machine is and belongs to, as `tailscale serve` will name the devices it lets in.
read -r host login < <(tailscale status --json | python3 -I -c '
import json, sys
status = json.load(sys.stdin)
me = status["Self"]
print(me["DNSName"].rstrip("."), status["User"][str(me["UserID"])]["LoginName"])')

umask 077
if [ ! -f "$settings" ]; then
  printf 'ATORIE_THREADS_TOKEN=%s\n' "$(openssl rand -hex 32)" >"$settings"
fi
token="$(sed -n 's/^ATORIE_THREADS_TOKEN=//p' "$settings")"
cat >"$settings" <<SETTINGS
ATORIE_THREADS_TOKEN=$token
ATORIE_THREADS_DATA=$data
ATORIE_REMOTE_URL=wss://$host:$port
ATORIE_REMOTE_PORT=$port
ATORIE_REMOTE_LOGIN=$login
ATORIE_CLAUDE_PATH=$(command -v claude)
PATH=$HOME/.bun/bin:$HOME/.local/bin:$(dirname "$(readlink -f "$(command -v node)")"):/usr/local/bin:/usr/bin:/bin
SETTINGS
SETTINGS_TOKEN="$token" SETTINGS_URL="wss://$host:$port/companion" python3 -I - "$config/worker-secrets.json" <<'PY'
import json, os, sys
path = sys.argv[1]
secrets = json.load(open(path))
account = os.environ.get("ATORIE_REMOTE_ACCOUNT") or secrets.get("REMOTE_COMPANION_ACCOUNT")
if not account:
    sys.exit("Say whose account it is for: ATORIE_REMOTE_ACCOUNT=<email>")
secrets.update(
    REMOTE_COMPANION_ACCOUNT=account,
    REMOTE_COMPANION_URL=os.environ["SETTINGS_URL"],
    REMOTE_COMPANION_TOKEN=os.environ["SETTINGS_TOKEN"],
)
with open(path + ".new", "w") as out:
    json.dump(secrets, out, indent=2)
os.replace(path + ".new", path)
PY
umask 022

# Stopped before anything else when memory runs out, and kept from taking all of it.
mkdir -p "$HOME/.config/systemd/user"
cat >"$HOME/.config/systemd/user/$name.service" <<UNIT
[Unit]
Description=Atorie's Companion for its owner's other devices (port $port, through tailscale serve)
After=network-online.target

[Service]
EnvironmentFile=$settings
WorkingDirectory=$data
ExecStart=$data/bin/companion
Restart=always
RestartSec=3
MemoryMax=2500M
MemorySwapMax=512M
OOMScoreAdjust=500

[Install]
WantedBy=default.target
UNIT
systemctl --user daemon-reload
systemctl --user enable --quiet "$name"
systemctl --user restart "$name"
# Its own port only: the setting is shared by every project on this machine (~/Dev/PORTS.md).
tailscale serve --bg --https "$port" "http://127.0.0.1:$port" >/dev/null
systemctl --user --no-pager --lines 5 status "$name"
