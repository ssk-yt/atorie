import { watch } from 'vue'

import { connectAutomation } from '@/app/automation/bridge/server'
import type { EditorStore } from '@/app/editor/active-store'

import { shareToolChoices } from './agent-access'
import { companionRuntime } from './runtime'

/**
 * Joins the MCP server this machine's Companion serves, for as long as the Companion says it
 * serves one for this editor (fork, docs/07 §9.1): the editor opened from the web starts no MCP
 * server, so the agents' calls reach the open document through the Companion's. Returns what
 * stops it.
 */
export function joinCompanionBridge(getStore: () => EditorStore): () => void {
  const stopSharing = shareToolChoices()
  const leave = watch(
    () => companionRuntime.bridge,
    (bridge, _before, onCleanup) => {
      if (!bridge) return
      const joined = connectAutomation(getStore, bridge.token, bridge.url)
      onCleanup(() => joined.disconnect())
    },
    { immediate: true }
  )
  return () => {
    stopSharing()
    leave()
  }
}
