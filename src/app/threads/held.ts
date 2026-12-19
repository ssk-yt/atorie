import { useEventListener } from '@vueuse/core'
import { watch } from 'vue'

import { threadsLive } from './enabled'
import { stopThread } from './live/takeback'
import { mockUI, threadById } from './mock/store'

/*
 * The thread the keyboard is on while no field has the focus (fork, 05 §5.6): the one whose
 * window was pressed or opened last, until the press lands elsewhere. A thread's window stays
 * marked as focused after the canvas is pressed, so that alone does not say whose Escape is.
 */
let held: string | null = null

/** Follows the presses that take a thread up or let it go; call it once, in the editor's setup. */
export function useHeldThread() {
  useEventListener(
    window,
    'pointerdown',
    (event) => {
      const pressed = event.target instanceof Element ? event.target : null
      held = pressed?.closest<HTMLElement>('[data-holds-thread]')?.dataset.holdsThread ?? null
    },
    { capture: true }
  )
  watch(
    () => mockUI.focused,
    (id) => {
      held = id
    }
  )
}

/** Escape stops the held thread (`stopThread`); false when none is held or it has nothing going. */
export function stopHeldThread(): boolean {
  const thread = threadsLive && held === mockUI.focused && held ? threadById(held) : undefined
  return !!thread && stopThread(thread)
}
