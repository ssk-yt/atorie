import { useDevicePixelRatio, useResizeObserver } from '@vueuse/core'
import { watch, type Ref } from 'vue'

import type { CanvasKit } from '@open-pencil/canvaskit'

type ResizeObserverOptions = {
  canvasRef: Ref<HTMLCanvasElement | null>
  getCanvasKitValue: () => CanvasKit | null
  resizeCanvas: (canvas: HTMLCanvasElement) => void
}

export function useCanvasResizeObserver({
  canvasRef,
  getCanvasKitValue,
  resizeCanvas
}: ResizeObserverOptions) {
  let resizeRaf = 0

  function cancelResize() {
    cancelAnimationFrame(resizeRaf)
  }

  function scheduleResize() {
    const canvas = canvasRef.value
    if (!canvas || !getCanvasKitValue()) return
    // Asked anew each time: a frame that never came must not hold back every later resize.
    cancelAnimationFrame(resizeRaf)
    resizeRaf = requestAnimationFrame(() => resizeCanvas(canvas))
  }

  // The canvas holds a size pinned to whole pixels, so its container tells when the page resizes.
  useResizeObserver([canvasRef, () => canvasRef.value?.parentElement], scheduleResize)
  // A move to a screen with another pixel ratio leaves the box as it was, so no resize reports it;
  // the bitmap is sized for the new ratio here instead of being stretched.
  const { pixelRatio } = useDevicePixelRatio()
  watch(pixelRatio, scheduleResize)

  return { cancelResize, scheduleResize }
}
