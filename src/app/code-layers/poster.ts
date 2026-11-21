import type { EditorStore } from '@/app/editor/active-store'

/** A clear pixel, drawn where a playing code layer's poster would show. */
let clear: HTMLCanvasElement | null = null

function clearPixel(): HTMLCanvasElement {
  if (!clear) {
    clear = document.createElement('canvas')
    clear.width = 1
    clear.height = 1
  }
  return clear
}

/**
 * Hides a code layer's poster while its code plays over it, so a layer with a transparent
 * background does not show its still through the motion; `false` shows it again.
 */
export function coverPoster(store: EditorStore, hash: string, nodeId: string, covered: boolean) {
  store.renderer?.setLiveImage(hash, covered ? clearPixel() : null, [nodeId])
}
