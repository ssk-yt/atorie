#!/bin/bash
# Puts this fork's Cloud on the internet through a Cloudflare Tunnel, so people open share links
# without Tailscale: figma.<domain> for the server and its editor, figma-files.<domain> for the
# object store, which browsers upload to and read from directly. Nothing listens on a public
# port: cloudflared dials out. Needs `cloudflared tunnel login` once (it writes ~/.cloudflared/cert.pem).
#
#   tools/dev/openfigma-cloud/public.sh [domain]
set -euo pipefail
domain="${1:-ssk.yt}"
name=openfigma
app="figma.$domain"
files="figma-files.$domain"
dir="$HOME/.cloudflared"
config="$dir/$name.yml"
log="${XDG_STATE_HOME:-$HOME/.local/state}/openfigma-tunnel.log"

[ -f "$dir/cert.pem" ] || { echo "Run 'cloudflared tunnel login' first." >&2; exit 1; }
cloudflared tunnel info "$name" >/dev/null 2>&1 || cloudflared tunnel create "$name"
id="$(cloudflared tunnel list --name "$name" --output json | grep -o '"id":"[^"]*"' | head -1 | cut -d'"' -f4)"
cloudflared tunnel route dns --overwrite-dns "$name" "$app"
cloudflared tunnel route dns --overwrite-dns "$name" "$files"
cat > "$config" <<YAML
tunnel: $id
credentials-file: $dir/$id.json
ingress:
  - hostname: $app
    service: http://127.0.0.1:28496
  - hostname: $files
    service: http://127.0.0.1:28497
  - service: http_status:404
YAML

# One tunnel process, started again after a change.
for pid in $(pgrep -f "cloudflared tunnel --config $config" || true); do kill "$pid" || true; done
mkdir -p "$(dirname "$log")"
setsid nohup cloudflared tunnel --config "$config" run "$name" >"$log" 2>&1 </dev/null &
echo "Tunnel $name: https://$app and https://$files (log: $log)"
