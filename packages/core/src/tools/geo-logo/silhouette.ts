import type { Path } from '@open-pencil/canvaskit'
import type { Fill, SceneGraph, SceneNode } from '@open-pencil/scene-graph'
import { getNodeLocalMatrix } from '@open-pencil/scene-graph/coordinate'
import Matrix from '@open-pencil/scene-graph/matrix'

import { makeBooleanSourcePath, placedPath } from '#core/canvas/boolean'
import { flattenLeaves, type FlattenLeaf } from '#core/canvas/flatten'
import { tracePath } from '#core/canvas/paths/verbs'
import type { SkiaRenderer } from '#core/canvas/renderer/skia'

/*
 * The silhouette `geo_trace` fits (fork, docs/03 §1.6): the shapes of a node painted in order, a
 * dark fill laying ink and a light one taking it away, as Skia's path operations merge them; then
 * its outlines sampled finely along their curves. Read from the vectors themselves, not from an
 * image of them.
 */

/** The outlines are sampled this many times across the silhouette's size. */
const SAMPLES_ACROSS = 4000

/** The shapes under `source`, bottom first, placed in its own coordinates. */
function leaves(graph: SceneGraph, source: SceneNode): FlattenLeaf[] {
  const own = Matrix.invert(getNodeLocalMatrix(source))
  if (!own) return []
  return flattenLeaves(graph, [source]).map(({ node, matrix }) => ({
    node,
    matrix: Matrix.multiply(own, matrix)
  }))
}

/** Whether a shape's paint lays ink (true), takes it away (false), or does neither (null). */
function inks(node: SceneNode): boolean | null {
  const fill: Fill | undefined = node.fills.findLast((f) => f.visible && f.opacity > 0)
  if (!fill) return null
  if (fill.type !== 'SOLID') return true
  const { r, g, b } = fill.color
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.5
}

/** The ink: dark shapes united, light ones taken away, in paint order; null when there is none. */
function ink(r: SkiaRenderer, graph: SceneGraph, source: SceneNode): Path | null {
  let merged: Path | null = null
  for (const { node, matrix } of leaves(graph, source)) {
    const lays = inks(node)
    if (lays === null || (!merged && !lays)) continue
    const own = makeBooleanSourcePath(r, node, graph)
    if (!own) continue
    const placed = placedPath(r, own, matrix)
    own.delete()
    if (!merged) {
      merged = placed
      continue
    }
    const next: Path | null = r.ck.Path.MakeFromOp(
      merged,
      placed,
      lays ? r.ck.PathOp.Union : r.ck.PathOp.Difference
    )
    placed.delete()
    if (!next) continue
    merged.delete()
    merged = next
  }
  return merged
}

/** The silhouette's outlines, each a closed polyline [x0, y0, x1, y1, …] in `source`'s coordinates. */
export function silhouetteOutlines(
  r: SkiaRenderer,
  graph: SceneGraph,
  source: SceneNode
): Float64Array[] {
  const path = ink(r, graph, source)
  if (!path) return []
  const bounds = path.computeTightBounds()
  const step = Math.max(bounds[2] - bounds[0], bounds[3] - bounds[1]) / SAMPLES_ACROSS
  const outlines: Float64Array[] = []
  let current: number[] = []
  let at: [number, number] = [0, 0]
  const finish = () => {
    if (current.length >= 6) outlines.push(Float64Array.from(current))
    current = []
  }
  tracePath(r.ck, path, {
    moveTo(x, y) {
      finish()
      current.push(x, y)
      at = [x, y]
    },
    lineTo(x, y) {
      const n = Math.max(1, Math.ceil(Math.hypot(x - at[0], y - at[1]) / step))
      for (let i = 1; i <= n; i++)
        current.push(at[0] + ((x - at[0]) * i) / n, at[1] + ((y - at[1]) * i) / n)
      at = [x, y]
    },
    cubicTo(x1, y1, x2, y2, x, y) {
      const rough =
        Math.hypot(x1 - at[0], y1 - at[1]) +
        Math.hypot(x2 - x1, y2 - y1) +
        Math.hypot(x - x2, y - y2)
      const n = Math.max(1, Math.ceil(rough / step))
      const [x0, y0] = at
      for (let i = 1; i <= n; i++) {
        const t = i / n
        const s = 1 - t
        current.push(
          s * s * s * x0 + 3 * s * s * t * x1 + 3 * s * t * t * x2 + t * t * t * x,
          s * s * s * y0 + 3 * s * s * t * y1 + 3 * s * t * t * y2 + t * t * t * y
        )
      }
      at = [x, y]
    },
    close() {
      // The last sample repeats the first.
      const n = current.length
      if (n >= 4 && current[0] === current[n - 2] && current[1] === current[n - 1])
        current.length = n - 2
      finish()
    }
  })
  finish()
  path.delete()
  return outlines
}
