import { invoke } from '@tauri-apps/api/core'
import { isClient, useEventListener, useLocalStorage } from '@vueuse/core'
import * as v from 'valibot'

import { isTauri } from '@/app/tauri/env'

/*
 * A Companion on this machine, paired with the editor (fork): the Companion a person runs on
 * their own computer (`atorie-companion`) opens the editor with its port and token after `#`,
 * which the editor keeps and takes out of the address. On that computer threads then run with
 * its own Claude Code, rather than the one beside the server the editor is opened from.
 */

// A Companion built before the rename opens the editor under its old name, `openfigma-companion`.
const PAIRING = /(?:^#|&)(?:atorie|openfigma)-companion=(\d{4,5})\.([0-9a-f]{64})(?:&|$)/

const pairedSchema = v.object({
  port: v.pipe(v.number(), v.integer(), v.minValue(1024), v.maxValue(65535)),
  token: v.pipe(v.string(), v.regex(/^[0-9a-f]{64}$/))
})

export type PairedCompanion = v.InferOutput<typeof pairedSchema>

const stored = useLocalStorage<string | null>('atorie:companion', null)

/** Takes a pairing from the address, so the token does not stay in it; true when there was one. */
function takePairing(): boolean {
  const match = PAIRING.exec(location.hash)
  if (!match) return false
  stored.value = JSON.stringify({ port: Number(match[1]), token: match[2] })
  history.replaceState(history.state, '', `${location.pathname}${location.search}`)
  return true
}
if (isClient) {
  takePairing()
  // Pasted into a tab that already has the editor open, the address changes only after `#`,
  // which loads nothing: the editor takes the pairing then, and loads again to connect to it.
  useEventListener('hashchange', () => {
    if (takePairing()) location.reload()
  })
}

/**
 * The desktop app pairs with the Companion this machine has run (fork): no Companion opens it with
 * a pairing after `#`, so it reads the token the Companion keeps (`companion_pairing`,
 * `desktop/src/agents/companion.rs`), each time it connects, as the token may have been made anew.
 */
export async function pairWithDesktopCompanion(
  desktop: { inApp: () => boolean; keptPairing: () => Promise<unknown> } = {
    inApp: isTauri,
    keptPairing: () => invoke('companion_pairing')
  }
): Promise<void> {
  if (!desktop.inApp()) return
  const found = await desktop.keptPairing().catch(() => null)
  const parsed = v.safeParse(pairedSchema, found)
  if (parsed.success) stored.value = JSON.stringify(parsed.output)
}

/** The Companion paired with this browser, or null when none was. */
export function pairedCompanion(): PairedCompanion | null {
  if (!stored.value) return null
  const parsed = v.safeParse(v.pipe(v.string(), v.parseJson(), pairedSchema), stored.value)
  return parsed.success ? parsed.output : null
}

/** Forgets the paired Companion, so this browser uses the server's again. */
export function forgetPairedCompanion() {
  stored.value = null
}

/**
 * Whether this editor's agents edit through an MCP server of its own: the development server's.
 * One opened from the web has none, and joins the one its Companion serves; so does the desktop
 * app (fork), whose own server is upstream's `openpencil-mcp`, which Atorie's people do not
 * install. A Companion that serves none leaves either to its own (`runtime.ts`).
 */
export function editorStartsMCP(): boolean {
  return import.meta.env.DEV
}

/** The editor's MCP server as an agent on this machine reaches it over HTTP. */
export function editorMCP(): { mcpUrl: string; mcpToken: string | null } | null {
  const server = __OPENPENCIL_LOCAL_AUTOMATION_HTTP_URL__
  if (!server) return null
  const url = new URL(server)
  url.pathname = `${url.pathname.replace(/\/$/, '')}/mcp`
  return { mcpUrl: url.toString(), mcpToken: __OPENPENCIL_LOCAL_AUTOMATION_TOKEN__ }
}
