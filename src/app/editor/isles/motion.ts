import { isleOf } from '@open-pencil/core'

import type { EditorStore } from '@/app/editor/session'
import { PLAY_LIMIT, anim, play, stop } from '@/app/threads/mock/anim'

/**
 * What plays as isles open and close: an isle's animations start by themselves the first time it
 * shows, pause while it does not, and go on when it shows again. One a person stopped stays so.
 */
export function createIsleMotion(store: EditorStore) {
  /** Every animation once started here; it never starts by itself again. */
  const started = new Set<string>()
  /** The animations an isle left playing, by isle. */
  const paused = new Map<string, string[]>()

  function inIsle(isleId: string): string[] {
    return [...anim.layers.values()]
      .filter((layer) => layer.source === 'code')
      .map((layer) => layer.nodeId)
      .filter((id) => isleOf(store.graph, store.state.currentPageId, id) === isleId)
  }

  function leave(isleId: string) {
    const playing = inIsle(isleId).filter((id) => anim.layers.get(id)?.playing)
    paused.set(isleId, playing)
    stop(playing)
  }

  function enter(isleId: string) {
    const here = inIsle(isleId)
    const still =
      document.documentElement.dataset.motion === 'off' ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const fresh = still ? [] : here.filter((id) => !started.has(id))
    for (const id of here) started.add(id)
    const again = (paused.get(isleId) ?? []).filter((id) => here.includes(id))
    paused.delete(isleId)
    play([...again, ...fresh].slice(0, PLAY_LIMIT))
  }

  return { enter, leave }
}
