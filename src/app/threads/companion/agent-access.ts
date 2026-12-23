import { useIntervalFn } from '@vueuse/core'
import * as v from 'valibot'
import { computed, onScopeDispose, ref, watch } from 'vue'

import { errorMessage } from '@open-pencil/std/errors'
import { DEADLINE_MS } from '@open-pencil/std/timing'
import {
  agentAccessSchema,
  clisWhereSchema,
  cliNameSchema,
  type AgentAccess,
  type CLIName,
  type CLIPlace,
  type CLIsWhere
} from '@open-pencil/threads/protocol'

import { disabledMCPTools } from '@/app/automation/mcp/preferences'
import { companion } from '@/app/threads/live/session'

import { companionRuntime, recheckCompanion } from './runtime'

/** How often, and how many times, a Companion that has no program to add yet is asked again. */
const PROGRAM_WAIT = { everyMs: 1500, tries: 20 }

/**
 * Whether the Companion has the program that is headless Atorie (`atorie mcp`), which the person's
 * own coding agents are given (fork, docs/03 §2.4).
 */
export function useAgentProgram() {
  const connected = computed(() => companionRuntime.status === 'connected')
  /** Whether a Companion is connected, not only heard from, and has the program to add. */
  const available = computed(
    () => connected.value && companionRuntime.hello?.agentCommand !== undefined
  )
  const asked = ref(0)

  // The Companion puts the program in place while it starts, after it may first have said hello.
  const waiting = useIntervalFn(
    () => {
      if (!connected.value) return
      if (available.value || asked.value >= PROGRAM_WAIT.tries) {
        waiting.pause()
        return
      }
      asked.value += 1
      recheckCompanion().catch((error: unknown) =>
        console.warn('[threads] could not ask the Companion again:', error)
      )
    },
    PROGRAM_WAIT.everyMs,
    { immediate: false, immediateCallback: true }
  )

  let left = false
  onScopeDispose(() => (left = true))

  /**
   * Connects to the Companion, which otherwise only an editor showing threads does: the settings
   * open without one too.
   */
  async function connect() {
    try {
      await companion()
    } catch (error) {
      console.warn('[threads] could not connect to the Companion:', error)
    }
    if (!left) waiting.resume()
  }

  return {
    available,
    connected,
    /** Connected, and asked long enough: an older Companion, or one that could not place it. */
    lacking: computed(
      () => connected.value && !available.value && asked.value >= PROGRAM_WAIT.tries
    ),
    connect
  }
}

/**
 * The coding agents on the Companion's machine that headless Atorie can be given to. A Companion
 * that says nothing of Antigravity is older than the choice, and knows only Claude Code.
 */
export function agentsToGive(): CLIName[] {
  const clis = companionRuntime.hello?.clis
  if (!clis?.agy) return ['claude']
  return cliNameSchema.options.filter((cli) => cli === 'claude' || clis[cli]?.found)
}

/** Which coding agents Windows has and which its WSL has, which looking starts; null without one. */
export async function agentsWithWSL(): Promise<CLIsWhere | null> {
  if (!companionRuntime.hello?.wsl) return null
  const client = await companion()
  return v.parse(clisWhereSchema, await client?.request('clis.where', {}, DEADLINE_MS.transfer))
}

/** Headless Atorie in one of the person's coding agents, added and taken away by its own command. */
export function useAgentAccess(cli: CLIName, place: CLIPlace = 'here') {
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
      const answer = await client.request(
        `agentAccess.${action}`,
        { cli, place },
        DEADLINE_MS.transfer
      )
      state.value = v.parse(agentAccessSchema, answer).state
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
    check: () => ask('get'),
    add: () => ask('add'),
    remove: () => ask('remove')
  }
}

/**
 * Has headless Atorie offer the tools chosen for the local server too: a change made here goes to
 * the Companion, which keeps it for a coding agent's next session. Returns what stops it.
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
