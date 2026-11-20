/**
 * How a window and its one-line tag swap when the zoom crosses the fold threshold. Both sit in
 * one holder that follows the layer, so the one going away never lags behind the canvas.
 * Decided (from instant, fade, fold and pop): pop. The one going away goes at once; the one
 * coming springs in.
 */
function reduced() {
  return (
    document.documentElement.dataset.motion === 'off' ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

const POP: Keyframe[] = [
  { opacity: 0, scale: '0.9', offset: 0 },
  { opacity: 1, scale: '1.04', offset: 0.6 },
  { opacity: 1, scale: '1', offset: 1 }
]
const POP_MS = 220

export function onFoldEnter(el: Element, done: () => void) {
  if (!(el instanceof HTMLElement) || reduced()) return done()
  let ended = false
  const end = () => {
    if (ended) return
    ended = true
    done()
  }
  try {
    const animation = el.animate(POP, { duration: POP_MS, easing: 'ease-out' })
    animation.onfinish = end
    animation.oncancel = end
  } catch {
    return end()
  }
  // Shown anyway if the animation never reports its end.
  setTimeout(end, POP_MS + 120)
}

export function onFoldLeave(_el: Element, done: () => void) {
  done()
}
