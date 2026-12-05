import { useEventListener } from '@vueuse/core'

import type { HorizontalScroller } from './history-swipe'
import { startsHistorySwipe } from './history-swipe'

function* scrollersUnder(event: WheelEvent): Generator<HorizontalScroller> {
  for (const target of event.composedPath()) {
    if (!(target instanceof Element) || target.scrollWidth <= target.clientWidth) continue
    const style = getComputedStyle(target)
    yield {
      scrollLeft: target.scrollLeft,
      scrollWidth: target.scrollWidth,
      clientWidth: target.clientWidth,
      overflowX: style.overflowX,
      direction: style.direction
    }
  }
}

/** WebKit's pinch, which it reports as gesture events rather than Ctrl+wheel. */
const WEBKIT_PINCH_EVENTS = ['gesturestart', 'gesturechange', 'gestureend']

/**
 * Keeps the editor's wheel gestures in the editor: Ctrl or Cmd with the wheel zooms the
 * canvas rather than the page, and a sideways trackpad swipe never goes back or forward in
 * the browser's history.
 *
 * Fork: it listens as the events go down, so a window that keeps its wheel to itself (a
 * thread's, which scrolls its messages) cannot let a pinch zoom the whole page, and it stops
 * WebKit's pinch the same way, which the canvas only stops over itself.
 */
export function useEditorWheelGuard(): void {
  useEventListener(
    document,
    'wheel',
    (event: WheelEvent) => {
      if (
        event.ctrlKey ||
        event.metaKey ||
        startsHistorySwipe(event, () => scrollersUnder(event))
      ) {
        event.preventDefault()
      }
    },
    { passive: false, capture: true }
  )
  useEventListener(
    document,
    WEBKIT_PINCH_EVENTS as Array<keyof DocumentEventMap>,
    (event: Event) => event.preventDefault(),
    { passive: false, capture: true }
  )
}
