#!/bin/bash
# The fork's checks on this PC (docs/dev-machine.md §6), beside GitHub's, which run on every push
# to `main`. Checks what changed since `base` (by default what is on GitHub's `main`), committed or
# not: one step at a time, each under a memory limit of its own, so a step that needs too much is
# stopped alone rather than the PC running out.
#
#   tools/dev/local-ci/run.sh [base] [--quick] [--all] [--no-browser]
#
# --quick stops after formatting and the changed files' lint, the check before a push. --all runs
# every package's unit tests whatever changed. The whole repository's lint and types are GitHub's.
set -uo pipefail
cd "$(git rev-parse --show-toplevel)"
export PATH="$HOME/.bun/bin:$HOME/.local/share/mise/installs/node/22/bin:$PATH"

base=origin/main
all=
quick=
browser=1
for arg in "$@"; do
  case "$arg" in
    --all) all=1 ;;
    --quick) quick=1 ;;
    --no-browser) browser= ;;
    -*) echo "Unknown option: $arg" >&2; exit 2 ;;
    *) base="$arg" ;;
  esac
done
git rev-parse --verify -q "$base^{commit}" >/dev/null || { echo "No such commit: $base" >&2; exit 2; }

changed="$(git diff --name-only --diff-filter=d "$base"; git ls-files -o --exclude-standard)"
touched="$(git diff --name-only "$base"; git ls-files -o --exclude-standard)"
[ -n "$touched" ] || [ -n "$all" ] || { echo "Nothing changed since $base."; exit 0; }
has() { grep -qE "$1" <<<"$touched"; }

# The memory a step needs free before it starts, beside its own limit.
SPARE_MB=1000
logs="$(mktemp -d /tmp/local-ci.XXXXXX)"
scratch="tsconfig.scratch-local-ci.json"
trap 'rm -f "$scratch"' EXIT
failed=()
number=0

# step <name> <limit in MB> <command…>: runs it under the limit, its output in a log.
step() {
  local name="$1" limit="$2" log started=$SECONDS code
  shift 2
  number=$((number + 1))
  log="$logs/$number.log"
  local free
  free="$(awk '/^MemAvailable/ { print int($2 / 1024) }' /proc/meminfo)"
  if [ "$free" -lt $((limit + SPARE_MB)) ]; then
    printf 'SKIP  %s: %s MB free, needs %s MB\n' "$name" "$free" $((limit + SPARE_MB))
    failed+=("$name (not run: too little memory)")
    return
  fi
  systemd-run --user --scope -q -p "MemoryMax=${limit}M" -p MemorySwapMax=0 "$@" >"$log" 2>&1
  code=$?
  if [ "$code" -eq 0 ]; then
    printf 'ok    %s (%ss)\n' "$name" $((SECONDS - started))
    return
  fi
  printf 'FAIL  %s (%ss, exit %s): %s\n' "$name" $((SECONDS - started)) "$code" "$log"
  tail -25 "$log" | sed 's/^/      /'
  failed+=("$name")
}

step 'format' 1000 bunx oxfmt --check .
step 'lint of the changed files' 2500 bun tools/checks/fork-lint/src/index.ts --changed "$base"
has '\.vue$' && step 'Vue templates' 1500 bun tools/checks/fork-lint/src/compile-vue.ts
# --quick: nothing below matches when nothing counts as changed.
[ -z "$quick" ] || { all=; touched=; }

if [ -n "$all" ] || has '^(packages/threads|tools/checks/fork-lint)/'; then
  step 'Companion types' 1500 bunx tsc --noEmit -p packages/threads/tsconfig.json
  step 'Companion and lint tool tests' 1500 bun test packages/threads/tests tools/checks/fork-lint/tests
fi

if [ -n "$all" ] || has '^packages/(headless|collab)/'; then
  step 'Headless Atorie types' 1500 bunx tsc --noEmit -p packages/headless/tsconfig.json
  step 'Headless Atorie tests' 1500 bun test packages/headless/tests
fi

# The app's types as the threads and the changed components reach them: the whole app does not fit.
# A changed TypeScript file's own types are the lint step's. App.vue reads most of the app, and is
# left to GitHub.
if has '^(src|packages/[^/]+/src)/'; then
  grep -E '^src/.*\.vue$' <<<"$changed" |
    grep -vE '^src/App\.vue' |
    python3 -I -c '
import json, sys
print(json.dumps({
    "extends": "./tsconfig.json",
    "references": [],
    "include": [
        "src/**/*.d.ts", "src/app/threads/**/*.ts", "src/components/threads/**/*.vue",
        "packages/core/src/global.d.ts", "packages/vue/src/global.d.ts",
        "packages/dom-css/src/cssom.d.ts", "packages/dom-css/src/postcss-value-parser.d.ts",
        "packages/design-jsx/src/global.d.ts", *sys.stdin.read().split(),
    ],
}))' >"$scratch"
  step 'app types (threads and changed components)' 3600 \
    env NODE_OPTIONS=--max-old-space-size=3200 bunx vue-tsc --noEmit -p "$scratch"
  rm -f "$scratch"
fi

# The packages' own tests, and those of what is built on them.
groups=
if [ -n "$all" ] || has '^(bun\.lock|package\.json|packages/(core|std|scene-graph|collab|fig|kiwi)/)'; then
  groups='scene-graph core render fig dom mcp cli vue app'
else
  has '^packages/(emit|drawio|mermaid|html-engine|design-jsx|dom-css|pen)/' && groups+=' dom mcp cli app'
  has '^packages/mcp/' && groups+=' mcp'
  has '^packages/cli/' && groups+=' cli'
  has '^packages/vue/' && groups+=' vue app'
  has '^(src|tests/app|tests/integration|packages/threads/src/protocol)/' && groups+=' app'
fi
for group in $(tr ' ' '\n' <<<"$groups" | awk 'NF && !seen[$0]++'); do
  step "unit tests: $group" 2500 bun tools/dev/unit-tests/src/run.ts "$group"
done

# The thread specs, with a development server and a browser of their own.
if [ -n "$browser" ] && { [ -n "$all" ] || has '^(src|tests/e2e|tests/helpers|playwright\.config\.ts|vite|packages/(threads|mcp|core|vue|scene-graph)/src)(/|$)'; }; then
  port() { portfor openfigma "$1"; }
  busy="$(ss -ltnH "( sport = :$(port 4) or sport = :$(port 1) or sport = :$(port 5) )")"
  if [ -n "$busy" ]; then
    printf 'SKIP  threads in the browser: its ports are in use\n%s\n' "$busy"
    failed+=('threads in the browser (not run: ports in use)')
  else
    step 'threads in the browser' 3000 env OPENPENCIL_TEST_SERVER=app \
      "OPENPENCIL_TEST_PORT=$(port 4)" "OPENPENCIL_TEST_MCP_PORT=$(port 1)" \
      "ATORIE_TEST_THREADS_PORT=$(port 5)" \
      bunx playwright test tests/e2e/threads --project openpencil --retries=2 --reporter=line
  fi
fi

if [ "${#failed[@]}" -gt 0 ]; then
  printf '\nNot passed (%ss): %s\n' "$SECONDS" "$(printf '%s; ' "${failed[@]}")"
  exit 1
fi
printf '\nAll passed (%ss). Logs: %s\n' "$SECONDS" "$logs"
