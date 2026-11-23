import { useIntervalFn } from '@vueuse/core'
import type { Awareness } from 'y-protocols/awareness'

import { SECOND_MS } from '@open-pencil/std/timing'

import { companionRuntime } from '@/app/threads/companion/runtime'

import { runsHere } from './notifications'
import { PEER_ID } from './peer'

/** How often this machine says in a threads room that its Companion is alive (03 §4.2). */
export const PRESENCE_BEAT_MS = 20 * SECOND_MS

/** The CLIs a Companion may run threads with, in the order its presence lists them. */
const CLIS = ['claude', 'codex'] as const

/**
 * This machine's Companion as the others in a threads room see it (03 §4.2): when it last said it
 * was alive, which CLIs it has ready, never their versions or plans, and the threads it runs.
 */
export interface CompanionPresence {
  beat: string
  clis: (typeof CLIS)[number][]
  running: string[]
}

/** This machine's Companion's presence, or nothing while none answers. */
function companionPresence(): CompanionPresence | undefined {
  const hello = companionRuntime.hello
  if (companionRuntime.status !== 'connected' || !hello) return undefined
  return {
    beat: new Date().toISOString(),
    clis: CLIS.filter((cli) => hello.clis[cli].found && hello.clis[cli].loggedIn),
    running: runsHere()
  }
}

/**
 * Keeps this page's presence in a threads room's `awareness` until the returned function takes it
 * out: its ID, which a run's lock names, and its Companion, from which the others tell whether a
 * run's runner still answers (03 §2.7).
 */
export function sharePresence(awareness: Awareness): () => void {
  const beat = () =>
    awareness.setLocalStateField('openfigma', { peer: PEER_ID, companion: companionPresence() })
  beat()
  const { pause } = useIntervalFn(beat, PRESENCE_BEAT_MS)
  return () => {
    pause()
    awareness.setLocalStateField('openfigma', null)
  }
}
