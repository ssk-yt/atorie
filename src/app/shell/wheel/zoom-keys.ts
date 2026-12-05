import { useEventListener } from '@vueuse/core'

/** The keys browsers zoom the page with, held with Ctrl or Cmd. */
const PAGE_ZOOM_KEYS = new Set(['=', '+', '-', '_', '0'])

/** Whether `event` would zoom the whole page rather than reach the editor. */
export function zoomsPage(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey'>): boolean {
  return (event.ctrlKey || event.metaKey) && PAGE_ZOOM_KEYS.has(event.key)
}

/**
 * Keeps the desktop app's page at its size (fork, docs/07 §9.1). On Windows the app turns
 * WebView2's zoom hotkeys on, since only then does a touchpad pinch reach the canvas, so Ctrl with
 * plus, minus or zero would zoom the whole page wherever the menu does not take them first. The
 * editor's own shortcuts still see the keys.
 */
export function useDesktopZoomKeyGuard(): void {
  useEventListener(
    document,
    'keydown',
    (event: KeyboardEvent) => {
      if (zoomsPage(event)) event.preventDefault()
    },
    { passive: false }
  )
}
