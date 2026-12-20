import { join } from 'node:path'

import { startServer } from '@open-pencil/mcp'
import { randomHex } from '@open-pencil/std/random'

/*
 * The editor's MCP server inside the Companion (fork, docs/07 §9.1): a Companion on a person's
 * own machine serves the MCP tools its agents call, since an editor opened from the web starts
 * none. The agents reach it over HTTP, and the editor in the browser joins its socket on the same
 * port to carry the calls out on the open document, as it does with the desktop app's server.
 */

/** Where the editor in the browser joins the server, and the token it registers with. */
export type EditorBridge = { url: string; token: string }

export type EditorMCP = {
  /** What the agents call. */
  mcp: { url: string; token: string }
  /** What the editor joins. */
  bridge: EditorBridge
  /** Its port on 127.0.0.1. */
  port: number
  close: () => Promise<void>
}

/**
 * Where Atorie's desktop app serves its editor from, which joins this server too (fork): Tauri's
 * origin on Windows, and on macOS and Linux.
 */
export const DESKTOP_ORIGINS = [
  'http://tauri.localhost',
  'https://tauri.localhost',
  'tauri://localhost'
]

/**
 * Starts the MCP server on a port of its own on 127.0.0.1, with a token made for this start. Only
 * the editor at `editorOrigin`, or the desktop app's, reads its HTTP routes from a page; its files
 * and discovery record stay in the Companion's data folder, apart from a desktop app's own server.
 */
export async function startEditorMCP(options: {
  editorOrigin: string
  dataRoot: string
  /** The folder the agents' file tools may read and write. */
  root: string
  /** Waits this long for an editor that went away, as a locked phone's does, before a call fails. */
  awayMs?: number
}): Promise<EditorMCP> {
  const token = randomHex(32)
  // The server reads where it records itself from the environment only.
  process.env.OPENPENCIL_MCP_DISCOVERY_PATH = join(options.dataRoot, 'mcp', 'mcp.json')
  const server = await startServer({
    httpPort: 0,
    withTcp: true,
    socketPath: join(options.dataRoot, 'mcp', 'mcp.sock'),
    authToken: token,
    corsOrigin: [options.editorOrigin, ...DESKTOP_ORIGINS],
    mcpRoot: options.root,
    appWaitTimeoutMs: options.awayMs
  })
  if (!server.httpPort) {
    await server.close()
    throw new Error('The MCP server did not get a port')
  }
  return {
    mcp: { url: `http://127.0.0.1:${server.httpPort}/mcp`, token },
    bridge: { url: `ws://127.0.0.1:${server.httpPort}`, token },
    port: server.httpPort,
    close: server.close
  }
}
