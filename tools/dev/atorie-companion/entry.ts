#!/usr/bin/env bun
// The Companion's executable: `atorie mcp` is headless Atorie, which a coding agent starts for
// itself; anything else is the Companion that runs threads (docs/07 §9.1). Each loads only its own.
if (process.argv[2] === 'mcp') {
  const { runHeadlessMCP } = await import('@open-pencil/headless')
  await runHeadlessMCP()
} else {
  await import('@open-pencil/threads/companion')
}
