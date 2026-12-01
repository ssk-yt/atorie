import { onScopeDispose, watch } from 'vue'

import { mockUI } from '@/app/threads/mock/store'

import type { ThreadsRoom, WindowPlace } from './room'

/*
 * Where each thread's window stands is the thread's own (fork): kept in the document's threads
 * room, so every device and everyone who opens the document finds a window where it was left,
 * rather than wherever their view happened to be when it opened. A thread not sent yet is this
 * device's alone and keeps its place locally (`local.ts`) until it is.
 */

/** How long a window's place settles before it is shared: a drag moves it on every frame. */
const SHARE_SETTLE_MS = 300

function samePlace(a: WindowPlace | undefined, b: WindowPlace): boolean {
  return a !== undefined && a.dx === b.dx && a.dy === b.dy
}

/**
 * Puts the room's places on the windows, follows the places others move, and shares the ones
 * moved here. Runs in the caller's effect scope, and stops with it.
 */
export function sharePlaces(room: ThreadsRoom) {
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
    const moved = new Map(
      [...mockUI.offsets].filter(([id, place]) => shared.has(id) && !samePlace(kept.get(id), place))
    )
    if (moved.size > 0) room.setPlaces(moved)
  }
  watch(
    () => [...mockUI.offsets.values()],
    () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(share, SHARE_SETTLE_MS)
    }
  )
  // A thread just sent shares the place it had while it was this device's.
  onScopeDispose(room.observe(() => (timer ??= setTimeout(share, SHARE_SETTLE_MS))))
  onScopeDispose(() => {
    if (timer) clearTimeout(timer)
  })
}
