import { isClient, useLocalStorage } from '@vueuse/core'
import { computed } from 'vue'

/*
 * Which way of choosing a thread's agent this browser tries (fork, being decided): `a` chooses in
 * the window's header until the first message, `b` there at any time, handing the thread over,
 * and `c` beside the threads panel's + when starting one. `?agent-picker=a|b|c` picks one, and
 * the browser keeps it.
 */

export type AgentPickerVariant = 'a' | 'b' | 'c'

const stored = useLocalStorage<AgentPickerVariant>('atorie:agent-picker', 'a')

function isVariant(value: string | null): value is AgentPickerVariant {
  return value === 'a' || value === 'b' || value === 'c'
}

if (isClient) {
  const asked = new URLSearchParams(location.search).get('agent-picker')
  if (isVariant(asked)) stored.value = asked
}

/** The way this browser chooses a thread's agent. */
export const agentPicker = computed<AgentPickerVariant>(() =>
  isVariant(stored.value) ? stored.value : 'a'
)
