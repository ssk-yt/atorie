import * as v from 'valibot'
import { computed, ref, watch } from 'vue'

import { errorMessage } from '@open-pencil/std/errors'
import { agentAccessSchema, type AgentAccess } from '@open-pencil/threads/protocol'

import { disabledMCPTools } from '@/app/automation/mcp/preferences'
import { companion } from '@/app/threads/live/session'

import { companionRuntime } from './runtime'

/**
 * Headless Atorie (`atorie mcp`) in the person's own Claude Code (fork, docs/03 §2.4): whether it
 * is there, and adding or taking it away, which the Companion does by Claude Code's own command.
 */
export function useAgentAccess() {
  const state = ref<AgentAccess['state'] | null>(null)
  const busy = ref(false)
  const problem = ref<string | null>(null)

  async function ask(action: 'get' | 'add' | 'remove') {
    if (busy.value) return
    busy.value = true
    problem.value = null
    try {
      const client = await companion()
      if (!client) throw new Error('Companion とつながっていません')
      if (action === 'add')
        await client.request('agentAccess.setTools', { disabledTools: disabledMCPTools.value })
      state.value = v.parse(agentAccessSchema, await client.request(`agentAccess.${action}`)).state
    } catch (error) {
      problem.value = errorMessage(error)
    } finally {
      busy.value = false
    }
  }

  return {
    state,
    busy,
    problem,
    /** Whether this Companion has the program to add. */
    available: computed(() => companionRuntime.hello?.agentCommand !== undefined),
    check: () => ask('get'),
    add: () => ask('add'),
    remove: () => ask('remove')
  }
}

/**
 * Has headless Atorie offer the tools chosen for the local server too: a change made here goes to
 * the Companion, which keeps it for the next Claude Code session. Returns what stops it.
 */
export function shareToolChoices(): () => void {
  return watch(
    disabledMCPTools,
    async (disabledTools) => {
      if (companionRuntime.hello?.agentCommand === undefined) return
      try {
        const client = await companion()
        await client?.request('agentAccess.setTools', { disabledTools })
      } catch (error) {
        console.warn('[threads] could not share the tool choices:', error)
      }
    },
    { deep: true }
  )
}
