/**
 * How floating panels open and close: thread windows, a badge's thread list, and floating
 * animation consoles. Decided: the spring. The other styles stay for reference. Each
 * window says where it comes from (the badge at its layer's corner, or its comment pin) as
 * `data-from-x` / `data-from-y`, relative to its own top-left. The motion uses the separate
 * `translate`, `scale` and `opacity` properties, so it never fights the `transform` that shrinks
 * windows with the canvas. Closing plays the same motion backwards; reduced motion opens and
 * closes at once.
 */
import { reactive } from 'vue'

export type WindowMotion = 'bubble' | 'slide' | 'morph' | 'spring' | 'none'

export const windowMotion = reactive({ style: 'spring' as WindowMotion })

const BADGE = 24

function reduced() {
  return (
    document.documentElement.dataset.motion === 'off' ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

function origin(el: HTMLElement) {
  return { x: Number(el.dataset.fromX ?? 0), y: Number(el.dataset.fromY ?? 0) }
}

/** Keyframes from closed to open, for the element as it is laid out. */
function frames(
  el: HTMLElement,
  style: WindowMotion
): { frames: Keyframe[]; options: KeyframeAnimationOptions } | null {
  const from = origin(el)
  switch (style) {
    case 'bubble': {
      // Scaling about the top-left, translated so the point that stays put is the badge.
      const s = 0.92
      return {
        frames: [
          { opacity: 0, scale: `${s}`, translate: `${from.x * (1 - s)}px ${from.y * (1 - s)}px` },
          { opacity: 1, scale: '1', translate: '0 0' }
        ],
        options: { duration: 180, easing: 'cubic-bezier(.2,.8,.2,1)' }
      }
    }
    case 'slide':
      return {
        frames: [
          { opacity: 0, translate: `${from.x < 0 ? -8 : 8}px 0` },
          { opacity: 1, translate: '0 0' }
        ],
        options: { duration: 160, easing: 'cubic-bezier(.2,.8,.2,1)' }
      }
    case 'morph': {
      // The frame starts as the badge, a 24px pill at the layer's corner, and opens out to the
      // window: the window is moved onto the badge and clipped to its size, then released.
      const w = el.offsetWidth || 384
      const h = el.offsetHeight || 300
      return {
        frames: [
          {
            translate: `${from.x - BADGE / 2}px ${from.y - BADGE / 2}px`,
            clipPath: `inset(0 ${w - BADGE}px ${h - BADGE}px 0 round ${BADGE / 2}px)`
          },
          { translate: '0 0', clipPath: 'inset(0 0 0 0 round 8px)' }
        ],
        options: { duration: 280, easing: 'cubic-bezier(.3,.9,.2,1)' }
      }
    }
    case 'spring':
      return {
        frames: [
          { opacity: 0, scale: '0.96', offset: 0 },
          { opacity: 1, scale: '1.015', offset: 0.6 },
          { opacity: 1, scale: '0.997', offset: 0.85 },
          { opacity: 1, scale: '1', offset: 1 }
        ],
        options: { duration: 320, easing: 'ease-out' }
      }
    default:
      return null
  }
}

/**
 * Runs a motion, and always calls `done`: if the browser rejects the keyframes, or the
 * animation never reports its end (a hidden tab, an element removed early), the panel is shown
 * or removed anyway, so a motion can never keep a window from opening or closing.
 */
function run(make: () => Animation | null, done: () => void, ms: number) {
  let finished = false
  const finish = () => {
    if (finished) return
    finished = true
    done()
  }
  try {
    const animation = make()
    if (!animation) return finish()
    animation.onfinish = finish
    animation.oncancel = finish
  } catch {
    return finish()
  }
  setTimeout(finish, ms + 120)
}

export function onWindowEnter(el: Element, done: () => void) {
  if (!(el instanceof HTMLElement) || reduced()) return done()
  const motion = frames(el, windowMotion.style)
  if (!motion) return done()
  const ms = Number(motion.options.duration ?? 200)
  run(
    () => {
      // The morph's content waits until the frame has nearly reached its size.
      if (windowMotion.style === 'morph') {
        for (const child of el.children) {
          child.animate([{ opacity: 0 }, { opacity: 0, offset: 0.55 }, { opacity: 1 }], {
            duration: 300,
            easing: 'ease-out'
          })
        }
      }
      return el.animate(motion.frames, motion.options)
    },
    done,
    ms
  )
}

export function onWindowLeave(el: Element, done: () => void) {
  if (!(el instanceof HTMLElement) || reduced()) return done()
  const motion = frames(el, windowMotion.style)
  if (!motion) return done()
  const ms = Math.round(Number(motion.options.duration ?? 160) * 0.75)
  run(
    () =>
      el.animate(motion.frames, {
        ...motion.options,
        duration: ms,
        direction: 'reverse',
        fill: 'forwards'
      }),
    done,
    ms
  )
}
