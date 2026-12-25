import { shallowRef, watch, type Ref } from 'vue'

import type { AgentDef } from '@open-pencil/threads/protocol'

import type { EditorStore } from '@/app/editor/active-store'

import { isCloudDocument, workspaceAgentsCloud } from './access'
import { homeOf } from './home'
import { threadsDocumentId } from './identity'
import { readableAgents } from './workspace-agents'

/*
 * The agents of a Cloud document that has no threads yet. Its threads room, which brings the
 * workspace's agents, opens as its first message is sent; until then its composer would name the
 * model a new agent has, not the one the thread is about to run with.
 */

/** What an agent runs with before the document's agents are known. */
export const NEW_AGENT = {
  runtime: 'claude',
  model: 'opus',
  effort: 'medium',
  mode: 'auto'
} as const

const ahead = shallowRef<readonly AgentDef[]>([])

/** The open document's agents, `known` once its threads room has any. */
export function agentsNowOrAhead(known: readonly AgentDef[] | undefined): readonly AgentDef[] {
  return known?.length ? known : ahead.value
}

/** Reads the agents of `document`'s workspace while the document has no threads of its own. */
export function followAgentsAhead(document: Ref<EditorStore | null | undefined>): void {
  watch(
    () => {
      const store = document.value
      return store && isCloudDocument(store) && !threadsDocumentId(store) ? homeOf(store) : null
    },
    async (home) => {
      const store = document.value
      ahead.value = []
      if (!home || !store) return
      const state = await workspaceAgentsCloud()
        .forDocument(store)
        .catch(() => null)
      // Another document may be in front by now.
      if (state?.seeded && document.value === store) ahead.value = readableAgents(state)
    },
    { immediate: true }
  )
}
