import { onScopeDispose, watch } from 'vue'

import { SECOND_MS } from '@open-pencil/std/timing'

import { mockUI } from '@/app/threads/mock/store'

import type { ThreadsRoom, WindowPlace } from './room'
import { isInStep } from './step'

/*
 * Where each thread's window stands is the thread's own (fork): kept in the document's threads
 * room, so every device and everyone who opens the document finds a window where it was left,
 * rather than wherever their view happened to be when it opened. A thread not sent yet is this
 * device's alone and keeps its place locally (`local.ts`) until it is.
 */

/** How long a window's place settles before it is shared: a drag moves it on every frame. */
const SHARE_SETTLE_MS = 300
/** How often a place held while out of step looks again whether it may be shared. */
const HELD_RETRY_MS = SECOND_MS

function samePlace(a: WindowPlace | undefined, b: WindowPlace): boolean {
  return a !== undefined && a.dx === b.dx && a.dy === b.dy
}

/**
 * Puts the room's places on the windows, follows the places others move, and shares the ones
 * moved here. Runs in the caller's effect scope, and stops with it.
 *
 * A window that takes its first place while the copy is not in step with the room (a device
 * that has not had the document yet) keeps it to itself until it is: the room may hold a place
 * for it not here yet, which would be written over otherwise. Once in step, the room's comes in
 * (`observePlaces`), or there is none and this one is shared.
 */
export function sharePlaces(room: ThreadsRoom, inStep = () => isInStep(room.documentId)) {
  const take = (ids: readonly string[] | null) => {
    const kept = room.places()
    for (const [id, place] of kept)
      if ((!ids || ids.includes(id)) && !samePlace(mockUI.offsets.get(id), place))
        mockUI.offsets.set(id, place)
  }
  take(null)
  onScopeDispose(room.observePlaces(take))

  let timer: ReturnType<typeof setTimeout> | null = null
  const share = () => {
    timer = null
    const shared = new Set(room.threads().map((record) => record.id))
    const kept = room.places()
    const settled = inStep()
    const changed = [...mockUI.offsets].filter(
      ([id, place]) => shared.has(id) && !samePlace(kept.get(id), place)
    )
    const moved = new Map(changed.filter(([id]) => settled || kept.has(id)))
    if (moved.size > 0) room.setPlaces(moved)
    // Held until the copy is in step, which may come with nothing new in the room to say so.
    if (moved.size < changed.length) timer = setTimeout(share, HELD_RETRY_MS)
  }
  watch(
    () => [...mockUI.offsets.values()],
    () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(share, SHARE_SETTLE_MS)
    }
  )
  // A thread just sent shares the place it had while it was this device's, and one placed while
  // out of step shares its place once the room's server has answered.
  onScopeDispose(room.observe(() => (timer ??= setTimeout(share, SHARE_SETTLE_MS))))
  onScopeDispose(() => {
    if (timer) clearTimeout(timer)
  })
}
