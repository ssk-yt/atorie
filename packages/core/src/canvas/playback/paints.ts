import { isEqual } from 'es-toolkit'

import type { Effect, Fill, GradientStop, Stroke } from '@open-pencil/scene-graph'
import type { Color } from '@open-pencil/scene-graph/primitives'

/** Paints, lines, and shadows on their way from what a layer had to what it has. */

export const mix = (from: number, to: number, k: number) => from + (to - from) * k

function mixColor(from: Color, to: Color, k: number): Color {
  return {
    r: mix(from.r, to.r, k),
    g: mix(from.g, to.g, k),
    b: mix(from.b, to.b, k),
    a: mix(from.a, to.a, k)
  }
}

const isGradient = ({ type }: Fill) => type.startsWith('GRADIENT')

/** A paint's stops, or a plain colour as stops that are all alike. */
function stopsLike(paint: Fill, like: readonly GradientStop[]): readonly GradientStop[] | null {
  if (paint.type === 'SOLID') return like.map((stop) => ({ ...stop, color: paint.color }))
  return paint.gradientStops?.length === like.length ? paint.gradientStops : null
}

/** One paint turning into another, or null when they have no steps between them. */
function mixPaint<T extends Fill>(from: T, to: T, k: number): T | null {
  if (isEqual(from, to)) return to
  if (!from.visible || !to.visible) return null
  const opacity = mix(from.opacity, to.opacity, k)
  if (from.type === 'SOLID' && to.type === 'SOLID') {
    return { ...to, color: mixColor(from.color, to.color, k), opacity }
  }
  const gradient = isGradient(to) ? to : from
  const other = gradient === to ? from : to
  if (!isGradient(gradient) || !gradient.gradientStops) return null
  if (other.type !== 'SOLID' && other.type !== gradient.type) return null
  const starts = stopsLike(from, gradient.gradientStops)
  const ends = stopsLike(to, gradient.gradientStops)
  if (!starts || !ends) return null
  const [start, end] = [from.gradientTransform, to.gradientTransform]
  const turns = start && end && other.type !== 'SOLID'
  return {
    ...to,
    type: gradient.type,
    opacity,
    gradientStops: ends.map((stop, index) => ({
      color: mixColor(starts[index].color, stop.color, k),
      position: mix(starts[index].position, stop.position, k)
    })),
    gradientTransform: turns
      ? {
          m00: mix(start.m00, end.m00, k),
          m01: mix(start.m01, end.m01, k),
          m02: mix(start.m02, end.m02, k),
          m10: mix(start.m10, end.m10, k),
          m11: mix(start.m11, end.m11, k),
          m12: mix(start.m12, end.m12, k)
        }
      : gradient.gradientTransform
  }
}

const fade = <T extends Fill>(paints: readonly T[], k: number): T[] =>
  paints.map((paint) => ({ ...paint, opacity: paint.opacity * k }))

/** Each paint turns into the one in its place, or the new ones fade in over the old. */
export function mixPaints<T extends Fill>(from: readonly T[], to: readonly T[], k: number): T[] {
  if (from.length === to.length) {
    const mixed = to.flatMap((paint, index) => mixPaint(from[index], paint, k) ?? [])
    if (mixed.length === to.length) return mixed
  }
  if (to.length === 0) return fade(from, 1 - k)
  return [...from, ...fade(to, k)]
}

export function mixStrokes(from: readonly Stroke[], to: readonly Stroke[], k: number): Stroke[] {
  return mixPaints(from, to, k).map((stroke, index) =>
    from.length === to.length && from.length > index
      ? { ...stroke, weight: mix(from[index].weight, to[index].weight, k) }
      : stroke
  )
}

/** Shadows and blurs that match grow and move; others change at once. */
export function mixEffects(from: readonly Effect[], to: readonly Effect[], k: number): Effect[] {
  const plain = to.every(
    (effect, index) =>
      from.at(index)?.type === effect.type &&
      from[index].visible === effect.visible &&
      (effect.type.endsWith('SHADOW') || effect.type.endsWith('BLUR'))
  )
  if (from.length !== to.length || !plain) return [...to]
  return to.map((effect, index) => ({
    ...effect,
    color: mixColor(from[index].color, effect.color, k),
    offset: {
      x: mix(from[index].offset.x, effect.offset.x, k),
      y: mix(from[index].offset.y, effect.offset.y, k)
    },
    radius: mix(from[index].radius, effect.radius, k),
    spread: mix(from[index].spread, effect.spread, k)
  }))
}
