import type { SceneGraph, SceneNode } from '@open-pencil/scene-graph'
import type { Vector } from '@open-pencil/scene-graph/primitives'

import { withPlayedValues } from './apply'
import type { LeavingLayer } from './leaving'
import { mix, mixEffects, mixPaints, mixStrokes } from './paints'
import type { EditPlayback, PlaybackTrack } from './plan'
import { typedText } from './text'

/** What layers show instead of what they hold, by layer. */
export type PlayedValues = ReadonlyMap<string, Partial<SceneNode>>

/** A new layer starts this small, as a box without area draws nothing or divides by zero. */
const SMALLEST = 1
/** About how tall a line of text is, in font sizes. */
const LINE_HEIGHT = 1.35

/** Starts and stops gently, as a hand moves a handle. */
function ease(t: number): number {
  const clamped = Math.min(1, Math.max(0, t))
  return clamped < 0.5 ? 4 * clamped ** 3 : 1 - (-2 * clamped + 2) ** 3 / 2
}

function progressOf(track: PlaybackTrack, elapsed: number): number {
  return Math.min(1, Math.max(0, (elapsed - track.start) / (track.end - track.start)))
}

/** The turn from `from` to `to` degrees the short way round. */
function mixAngle(from: number, to: number, k: number): number {
  const turn = ((((to - from) % 360) + 540) % 360) - 180
  return from + turn * k
}

const NUMBERS = [
  'x',
  'y',
  'width',
  'height',
  'opacity',
  'cornerRadius',
  'topLeftRadius',
  'topRightRadius',
  'bottomRightRadius',
  'bottomLeftRadius',
  'fontSize'
] as const

function changedValues(node: SceneNode, from: Partial<SceneNode>, k: number): Partial<SceneNode> {
  const values: Partial<SceneNode> = {}
  for (const field of NUMBERS) {
    const start = from[field]
    if (start !== undefined) values[field] = mix(start, node[field], k)
  }
  if (from.rotation !== undefined) values.rotation = mixAngle(from.rotation, node.rotation, k)
  if (from.fills) values.fills = mixPaints(from.fills, node.fills, k)
  if (from.strokes) values.strokes = mixStrokes(from.strokes, node.strokes, k)
  if (from.effects) values.effects = mixEffects(from.effects, node.effects, k)
  return values
}

/** What the track's layer shows at `elapsed`, or null once its part is over. */
function trackValues(
  node: SceneNode,
  track: PlaybackTrack,
  elapsed: number
): Partial<SceneNode> | null {
  if (elapsed >= track.end) return null
  if (track.isNew && elapsed < track.start) return { opacity: 0 }
  const progress = progressOf(track, elapsed)
  if (track.kind === 'type') return typedText(node, track.from.text ?? '', progress)
  const k = ease(progress)
  if (track.kind === 'change') return changedValues(node, track.from, k)
  if (track.kind === 'leave') return { opacity: node.opacity * (1 - k) }
  if (track.kind === 'fade') return { opacity: node.opacity * k }
  return {
    width: mix(Math.min(SMALLEST, node.width), node.width, k),
    height: mix(Math.min(SMALLEST, node.height), node.height, k)
  }
}

/** The layer a track plays: the document's, or for one that leaves the copy the playback has. */
function layerOf(graph: SceneGraph, { leaving }: EditPlayback, track: PlaybackTrack) {
  if (track.kind !== 'leave') return graph.getNode(track.nodeId)
  return leaving.find(({ layers }) => layers[0].id === track.nodeId)?.layers[0]
}

/** The deleted layers still fading at `elapsed`. */
export function stillLeaving({ leaving, tracks }: EditPlayback, elapsed: number): LeavingLayer[] {
  const fading = new Set(
    tracks.flatMap(({ kind, nodeId, end }) => (kind === 'leave' && elapsed < end ? [nodeId] : []))
  )
  return leaving.filter(({ layers }) => fading.has(layers[0].id))
}

/** What every layer still playing shows at `elapsed` milliseconds, added to `values`. */
export function playedValues(
  graph: SceneGraph,
  playback: EditPlayback,
  elapsed: number,
  values = new Map<string, Partial<SceneNode>>()
): Map<string, Partial<SceneNode>> {
  for (const track of playback.tracks) {
    const node = layerOf(graph, playback, track)
    const played = node && trackValues(node, track, elapsed)
    if (played) values.set(track.nodeId, { ...values.get(track.nodeId), ...played })
  }
  return values
}

/** Where the typing is in a text's box, near enough for a cursor: a line's share of its width. */
function typingPoint(node: SceneNode, progress: number): Vector {
  const lines = Math.max(1, Math.round(node.height / Math.max(1, node.fontSize * LINE_HEIGHT)))
  const at = Math.min(progress * lines, lines - 1e-6)
  const line = Math.floor(at)
  return { x: node.width * (at - line), y: (node.height * (line + 1)) / lines }
}

/** The track being worked on: the last to have started, or the first before any has. */
function currentTrack(playback: EditPlayback, elapsed: number): PlaybackTrack | undefined {
  let current = playback.tracks.at(0)
  for (const track of playback.tracks) {
    if (!current || (track.start <= elapsed && track.start > current.start)) current = track
  }
  return current
}

/** Where the agent's hand is at `elapsed`, on the page: the corner or the character it works on. */
export function playbackPoint(
  graph: SceneGraph,
  playback: EditPlayback,
  elapsed: number,
  values: PlayedValues
): Vector | null {
  const track = currentTrack(playback, elapsed)
  const node = track && layerOf(graph, playback, track)
  if (!track || !node) return null
  return withPlayedValues(graph, values, stillLeaving(playback, elapsed), () => {
    const { x, y } = graph.getAbsolutePosition(node.id)
    const progress = progressOf(track, elapsed)
    if (track.kind === 'type') {
      const at = typingPoint(node, progress)
      return { x: x + at.x, y: y + at.y }
    }
    // A layer not drawn yet is started from its corner.
    if (track.isNew && progress === 0) return { x, y }
    return { x: x + node.width, y: y + node.height }
  })
}
