import { describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { DESKTOP_ORIGINS, startEditorMCP } from '#threads/server/editor-bridge'

async function bridge() {
  const dataRoot = await mkdtemp(join(tmpdir(), 'atorie-bridge-'))
  const editor = await startEditorMCP({
    editorOrigin: 'https://atorie.ssk.yt',
    dataRoot,
    root: dataRoot
  })
  return {
    editor,
    async close() {
      await editor.close()
      await rm(dataRoot, { recursive: true, force: true })
    }
  }
}

/** What the server tells a page from `origin` it may read, as a browser asks before it does. */
async function allowedFor(url: string, origin: string): Promise<string | null> {
  const health = new URL('/health', url.replace(/^ws/, 'http'))
  const response = await fetch(health, { method: 'OPTIONS', headers: { Origin: origin } })
  return response.headers.get('access-control-allow-origin')
}

describe("the editor's MCP server inside the Companion (fork)", () => {
  test('the editor on the web and the desktop app read it from their pages, and no other site', async () => {
    const opened = await bridge()
    const { editor } = opened
    try {
      expect(await allowedFor(editor.bridge.url, 'https://atorie.ssk.yt')).toBe(
        'https://atorie.ssk.yt'
      )
      for (const origin of DESKTOP_ORIGINS)
        expect(await allowedFor(editor.bridge.url, origin)).toBe(origin)
      expect(await allowedFor(editor.bridge.url, 'https://example.com')).not.toBe(
        'https://example.com'
      )
    } finally {
      await opened.close()
    }
  })
})
