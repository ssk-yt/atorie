#!/bin/bash
# The CPU time of Atorie's Cloud Worker (docs/07 §9.1), from Cloudflare's analytics: calls, CPU
# time, and how each call ended, over the last hours. The free plan allows 10 ms of CPU per call
# and stops a Worker that keeps going over; a call it stopped ends as `exceededResources` (the
# browser shows error 1102). Reads the deploy token from ~/.config/atorie/cloudflare.env.
#
#   tools/dev/atorie-cloud/cpu.sh [hours=24] [--hourly]
set -euo pipefail
hours=24
hourly=false
for arg in "$@"; do
  case "$arg" in
    --hourly) hourly=true ;;
    *[!0-9]* | '') echo "usage: $0 [hours] [--hourly]" >&2; exit 2 ;;
    *) hours="$arg" ;;
  esac
done
set -a
. "$HOME/.config/atorie/cloudflare.env"
set +a
since=$(date -u -d "-$hours hours" +%Y-%m-%dT%H:%M:%SZ)
until=$(date -u +%Y-%m-%dT%H:%M:%SZ)

query() {
  jq -n --arg q "$1" --arg a "$CLOUDFLARE_ACCOUNT_ID" --arg s "$since" --arg u "$until" \
    '{query: $q, variables: {a: $a, s: $s, u: $u}}' |
    curl -fsS https://api.cloudflare.com/client/v4/graphql \
      -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" -H 'Content-Type: application/json' -d @- |
    jq -e 'if .errors then (.errors | tostring | halt_error) else .data.viewer.accounts[0] end'
}
fields='sum { requests errors } quantiles { cpuTimeP50 cpuTimeP99 } max { cpuTime }'
filter='filter: { scriptName: "atorie-cloud", datetime_geq: $s, datetime_leq: $u }'
ms='(. / 1000 * 10 | round / 10)'

echo "atorie-cloud, $since .. $until (CPU in ms; the free plan allows 10 per call)"
query "query(\$a: String!, \$s: Time!, \$u: Time!) { viewer { accounts(filter: { accountTag: \$a }) {
  workersInvocationsAdaptive(limit: 20, $filter, orderBy: [sum_requests_DESC]) {
    $fields dimensions { status } } } } }" |
  jq -r "[\"status\", \"calls\", \"errors\", \"p50\", \"p99\", \"max\"],
    (.workersInvocationsAdaptive[] | [.dimensions.status, .sum.requests, .sum.errors,
      (.quantiles.cpuTimeP50 | $ms), (.quantiles.cpuTimeP99 | $ms), (.max.cpuTime | $ms)])
    | @tsv" | column -t -s $'\t'

if $hourly; then
  echo
  query "query(\$a: String!, \$s: Time!, \$u: Time!) { viewer { accounts(filter: { accountTag: \$a }) {
    workersInvocationsAdaptive(limit: 1000, $filter, orderBy: [datetimeHour_ASC]) {
      $fields dimensions { datetimeHour status } } } } }" |
    jq -r "[\"hour (UTC)\", \"status\", \"calls\", \"p50\", \"p99\", \"max\"],
      (.workersInvocationsAdaptive[] | [.dimensions.datetimeHour, .dimensions.status,
        .sum.requests, (.quantiles.cpuTimeP50 | $ms), (.quantiles.cpuTimeP99 | $ms),
        (.max.cpuTime | $ms)]) | @tsv" | column -t -s $'\t'
fi

stopped=$(query "query(\$a: String!, \$s: Time!, \$u: Time!) { viewer { accounts(filter: { accountTag: \$a }) {
  workersInvocationsAdaptive(limit: 20, $filter) { sum { requests } dimensions { status } } } } }" |
  jq '[.workersInvocationsAdaptive[] | select(.dimensions.status == "exceededResources")
    | .sum.requests] | add // 0')
echo
if [ "$stopped" -gt 0 ]; then
  echo "Cloudflare stopped $stopped calls for going over their limits (error 1102)."
  exit 1
fi
echo "No call was stopped for its CPU time."
