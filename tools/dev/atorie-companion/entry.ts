#!/usr/bin/env bun
// The Companion's executable: `mcp` is headless Atorie, which a coding agent starts for itself, and
// `mcp-full` the part of it that opens documents; `editor-mcp` is the MCP server of the document
// open in the desktop app, which the app starts; `mcp-relay` passes an
// agent inside WSL on to that server; anything else is the Companion that runs threads
// (docs/07 §9.1). Each loads only its own.
switch (process.argv[2]) {
  case 'mcp': {
    const { runFront } = await import('@open-pencil/headless/front')
    await runFront()
    break
  }
  case 'mcp-full': {
    const { runHeadlessMCP } = await import('@open-pencil/headless')
    await runHeadlessMCP()
    break
  }
  case 'editor-mcp':
    await import('@open-pencil/mcp/http')
    break
  case 'mcp-relay': {
    const { runRelay } = await import('@open-pencil/threads/relay')
    await runRelay()
    break
  }
  default:
    await import('@open-pencil/threads/companion')
}
