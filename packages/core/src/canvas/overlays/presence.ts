import type { Canvas } from '@open-pencil/canvaskit'
import type { SceneGraph } from '@open-pencil/scene-graph'

import { radiusHandles } from '#core/canvas/playback'
import type { PresenceCursor, SkiaRenderer } from '#core/canvas/renderer/skia'
import { HANDLE_HALF_SIZE } from '#core/constants'
import { worldXToScreen, worldYToScreen } from '#core/geometry/viewport'

import { outlineNode } from './outline'

const CURSOR_SIZE = 9
const LABEL_PADDING_X = 4
const LABEL_PADDING_Y = 2
const LABEL_FONT_SIZE = 10
const LABEL_OFFSET_X = 12
const LABEL_OFFSET_Y = 20
/** Longer names end with an ellipsis. */
const LABEL_MAX_WIDTH = 160
/** The sparkle that marks an agent's name. */
const LABEL_SPARKLE_RADIUS = 4
const LABEL_SPARKLE_GAP = 3
/** What an agent's hand works on. */
const HANDLE_SIZE = 7
const CARET_WIDTH = 2

function drawSelection(r: SkiaRenderer, canvas: Canvas, graph: SceneGraph, cursor: PresenceCursor) {
  if (!cursor.selection?.length && !cursor.outline?.length) return
  const { r: red, g, b } = cursor.color
  r.auxStroke.setColorComponents(red, g, b, 0.6)
  r.auxStroke.setStrokeWidth(1.5)
  r.auxStroke.setPathEffect(null)
  // Outlines of what is not a layer yet, such as JSX an agent is still streaming.
  for (const rect of cursor.outline ?? []) {
    canvas.drawRect(
      r.ck.XYWHRect(
        worldXToScreen(r, rect.x),
        worldYToScreen(r, rect.y),
        rect.width * r.zoom,
        rect.height * r.zoom
      ),
      r.auxStroke
    )
  }
  // In the layer's own space, so the box tracks rotation, flips, and parent transforms.
  const box = { color: r.ck.Color4f(red, g, b, 0.6), width: 1.5 }
  for (const nodeId of cursor.selection ?? []) outlineNode(r, canvas, graph, nodeId, box)
}

/** The box an agent's hand works on with the handles it holds it by, or where it types (fork). */
function drawWork(
  r: SkiaRenderer,
  canvas: Canvas,
  graph: SceneGraph,
  { color: { r: red, g, b }, work }: PresenceCursor
) {
  const node = work && graph.getNode(work.nodeId)
  if (!work || !node) return
  const color = r.ck.Color4f(red, g, b, 1)
  if (work.caret) {
    const { x, y0, y1 } = work.caret
    r.auxFill.setColor(color)
    const left = worldXToScreen(r, x) - CARET_WIDTH / 2
    const top = worldYToScreen(r, y0)
    canvas.drawRect(r.ck.XYWHRect(left, top, CARET_WIDTH, (y1 - y0) * r.zoom), r.auxFill)
    return
  }
  // Nothing to hold until it is there, and no box around a text while it is typed. The handles a
  // corner is rounded by show before they are taken, for the hand to go to one.
  const rounds = work.gesture === 'round'
  if ((!work.holding && !rounds) || work.gesture === 'type') return
  outlineNode(r, canvas, graph, node.id, { color, width: 1.5 })
  const { x, y } = graph.getAbsolutePosition(node.id)
  if (rounds) {
    r.auxStroke.setColor(color)
    r.auxStroke.setStrokeWidth(1.5)
    r.auxStroke.setPathEffect(null)
    r.auxFill.setColor(r.ck.WHITE)
    for (const handle of Object.values(radiusHandles(node, r.zoom))) {
      const [cx, cy] = [worldXToScreen(r, x + handle.x), worldYToScreen(r, y + handle.y)]
      canvas.drawCircle(cx, cy, HANDLE_HALF_SIZE, r.auxFill)
      canvas.drawCircle(cx, cy, HANDLE_HALF_SIZE, r.auxStroke)
    }
    // The resize handles would cover the corners as they turn round.
    return
  }
  for (const [cx, cy] of [
    [x, y],
    [x + node.width, y],
    [x, y + node.height],
    [x + node.width, y + node.height]
  ]) {
    const handle = r.ck.XYWHRect(
      worldXToScreen(r, cx) - HANDLE_SIZE / 2,
      worldYToScreen(r, cy) - HANDLE_SIZE / 2,
      HANDLE_SIZE,
      HANDLE_SIZE
    )
    r.auxFill.setColor(r.ck.WHITE)
    canvas.drawRect(handle, r.auxFill)
    r.auxStroke.setColor(color)
    r.auxStroke.setStrokeWidth(1.5)
    r.auxStroke.setPathEffect(null)
    canvas.drawRect(handle, r.auxStroke)
  }
}

function arrowPath(r: SkiaRenderer, x: number, y: number) {
  const S = CURSOR_SIZE
  const builder = new r.ck.PathBuilder()
  builder.moveTo(x, y)
  builder.lineTo(x, y + S * 1.35)
  builder.lineTo(x + S * 0.38, y + S * 1.0)
  builder.lineTo(x + S * 0.72, y + S * 1.5)
  builder.lineTo(x + S * 0.92, y + S * 1.38)
  builder.lineTo(x + S * 0.58, y + S * 0.88)
  builder.lineTo(x + S * 1.0, y + S * 0.82)
  builder.close()
  return builder.detachAndDelete()
}

/** A four-point sparkle of radius `R` centered on `cx`, `cy`. */
function sparklePath(r: SkiaRenderer, cx: number, cy: number, R: number) {
  const inner = R * 0.32
  const builder = new r.ck.PathBuilder()
  builder.moveTo(cx, cy - R)
  builder.lineTo(cx + inner, cy - inner)
  builder.lineTo(cx + R, cy)
  builder.lineTo(cx + inner, cy + inner)
  builder.lineTo(cx, cy + R)
  builder.lineTo(cx - inner, cy + inner)
  builder.lineTo(cx - R, cy)
  builder.lineTo(cx - inner, cy - inner)
  builder.close()
  return builder.detachAndDelete()
}

/** The pointer, filled with a person's color, or for an agent its owner's, and outlined in white. */
function drawArrow(r: SkiaRenderer, canvas: Canvas, x: number, y: number, cursor: PresenceCursor) {
  const path = arrowPath(r, x, y)
  r.auxStroke.setColor(r.ck.WHITE)
  r.auxStroke.setStrokeWidth(2)
  r.auxStroke.setPathEffect(null)
  canvas.drawPath(path, r.auxStroke)
  const { r: red, g, b } = cursor.color
  r.auxFill.setColorComponents(red, g, b, 1)
  canvas.drawPath(path, r.auxFill)
  path.delete()
}

/**
 * A name pill: filled for people; for agents outlined in the owner's color, with a
 * sparkle before the name.
 */
function drawLabel(r: SkiaRenderer, canvas: Canvas, x: number, y: number, cursor: PresenceCursor) {
  const provider = r.fontProvider
  if (!cursor.name || !provider) return
  const { r: red, g, b } = cursor.color
  const color = r.ck.Color4f(red, g, b, 1)
  const agent = cursor.kind === 'agent'
  const badge = agent ? LABEL_SPARKLE_RADIUS * 2 + LABEL_SPARKLE_GAP : 0
  const pillX = x + LABEL_OFFSET_X - LABEL_PADDING_X
  const pillY = y + LABEL_OFFSET_Y - LABEL_FONT_SIZE - LABEL_PADDING_Y + 2
  const pillHeight = LABEL_FONT_SIZE + LABEL_PADDING_Y * 2
  // Shaped like other canvas labels: kerning, fallback fonts, and RTL names.
  r.labelParagraphCache.use(
    r.ck,
    provider,
    cursor.name,
    LABEL_FONT_SIZE,
    LABEL_MAX_WIDTH,
    agent ? color : r.ck.WHITE,
    r.fontGeneration,
    ({ paragraph, metrics }) => {
      const pill = r.ck.RRectXY(
        r.ck.XYWHRect(pillX, pillY, badge + metrics.width + LABEL_PADDING_X * 2, pillHeight),
        4,
        4
      )
      r.auxFill.setColor(agent ? r.ck.WHITE : color)
      canvas.drawRRect(pill, r.auxFill)
      if (agent) {
        r.auxStroke.setColor(color)
        r.auxStroke.setStrokeWidth(1)
        r.auxStroke.setPathEffect(null)
        canvas.drawRRect(pill, r.auxStroke)
        const sparkle = sparklePath(
          r,
          pillX + LABEL_PADDING_X + LABEL_SPARKLE_RADIUS,
          pillY + pillHeight / 2,
          LABEL_SPARKLE_RADIUS
        )
        r.auxFill.setColor(color)
        canvas.drawPath(sparkle, r.auxFill)
        sparkle.delete()
      }
      canvas.drawParagraph(
        paragraph,
        pillX + LABEL_PADDING_X + badge,
        pillY + (pillHeight - metrics.height) / 2
      )
    }
  )
}

/** Cursors of people and agents in screen space, with outlines of what they selected. */
export function drawPresenceCursors(
  r: SkiaRenderer,
  canvas: Canvas,
  graph: SceneGraph,
  cursors?: PresenceCursor[]
): void {
  for (const cursor of cursors ?? []) {
    const x = worldXToScreen(r, cursor.x)
    const y = worldYToScreen(r, cursor.y)
    if (cursor.work) drawWork(r, canvas, graph, cursor)
    else drawSelection(r, canvas, graph, cursor)
    drawArrow(r, canvas, x, y, cursor)
    drawLabel(r, canvas, x, y, cursor)
  }
}
