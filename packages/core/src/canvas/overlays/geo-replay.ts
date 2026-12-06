import type { Canvas, Paint, Path, PathBuilder } from '@open-pencil/canvaskit'
import type { SceneGraph, SceneNode } from '@open-pencil/scene-graph'
import { parseColor } from '@open-pencil/scene-graph/color'

import type { SkiaRenderer } from '#core/canvas/renderer/skia'
import { GEO_CONSTRUCTION_NAME, GEO_GUIDE_COLOR, GEO_MARK_NAME } from '#core/geo-logo/layers'
import type { Run } from '#core/geo-logo/outline'
import type { ReplayGuide, ReplayPlan } from '#core/geo-logo/replay'
import { primitiveLength, type Primitive } from '#core/geo-logo/resolve'
import { MARK_INK } from '#core/geo-logo/svg'

import { inNodeSpace } from './outline'

/*
 * Drawing a logo frame's replay over the canvas (fork, docs/05 §4.9): the frame is covered with its
 * own background, and the construction is drawn as `planReplay` times it, in construction units
 * placed into the frame. Screen space, every frame, never in the document or an export.
 */

/** A replay on screen, from `startTime` (performance.now()). */
export interface GeoReplay {
  frameId: string
  pageId: string
  plan: ReplayPlan
  startTime: number
  /** The marks filled, made on first draw and freed with the replay. */
  marks?: { before: Path | null; after: Path | null }
}

/** Screen pixels. */
const GUIDE_WIDTH = 1
const TRACE_WIDTH = 2
const POINT_RADIUS = 2.5
const GUIDE_ALPHA = 0.85
const DEG = 180 / Math.PI

function ease(t: number): number {
  if (t <= 0) return 0
  if (t >= 1) return 1
  return 1 - (1 - t) ** 3
}
const progress = (now: number, start: number, end: number) =>
  end <= start ? (now >= end ? 1 : 0) : ease((now - start) / (end - start))

type RGB = { r: number; g: number; b: number }

/** A layer's first shown solid paint, as colour and opacity. */
function solidOf(node: SceneNode | undefined): { color: RGB; alpha: number } | null {
  const fill = node?.fills.find((f) => f.visible && f.type === 'SOLID')
  return fill?.type === 'SOLID' ? { color: fill.color, alpha: fill.opacity * fill.color.a } : null
}

function childNamed(graph: SceneGraph, frame: SceneNode, name: string) {
  return graph.getChildren(frame.id).find((child) => child.name === name)
}

/** An arc of `sweep` degrees on `oval`; a whole turn in two halves, which Skia draws. */
function arc(path: PathBuilder, oval: Float32Array, start: number, sweep: number, moveTo: boolean) {
  if (Math.abs(sweep) < 359.99) {
    path.arcToOval(oval, start, sweep, moveTo)
    return
  }
  path.arcToOval(oval, start, sweep / 2, moveTo)
  path.arcToOval(oval, start + sweep / 2, sweep / 2, false)
}

/** `prims`, one outline, as far as `length` along it; closed once whole. */
function addOutline(
  r: SkiaRenderer,
  path: PathBuilder,
  prims: readonly Primitive[],
  length: number
) {
  let left = length
  path.moveTo(prims[0].a[0], prims[0].a[1])
  for (const p of prims) {
    const whole = primitiveLength(p)
    const part = whole > 0 ? Math.min(1, left / whole) : 1
    if (part <= 0) return
    if (p.type === 'line') {
      path.lineTo(p.a[0] + (p.b[0] - p.a[0]) * part, p.a[1] + (p.b[1] - p.a[1]) * part)
    } else {
      const [cx, cy] = p.c
      const oval = r.ck.LTRBRect(cx - p.r, cy - p.r, cx + p.r, cy + p.r)
      const start = Math.atan2(p.a[1] - cy, p.a[0] - cx) * DEG
      arc(path, oval, start, (p.sweep ? 1 : -1) * p.delta * DEG * part, false)
    }
    left -= whole
  }
  path.close()
}

const outlineLength = (prims: readonly Primitive[]) =>
  prims.reduce((sum, p) => sum + primitiveLength(p), 0)

/** The ink of `runs`, as the mark lays it: add runs united, cut runs taken away. */
function markPath(r: SkiaRenderer, runs: readonly Run[]): Path | null {
  let merged: Path | null = null
  for (const run of runs) {
    if (!merged && run.op === 'cut') continue
    const builder = new r.ck.PathBuilder()
    for (const prims of run.outlines) addOutline(r, builder, prims, Infinity)
    const own = builder.detachAndDelete()
    if (!merged) {
      merged = own
      continue
    }
    const next: Path | null = r.ck.Path.MakeFromOp(
      merged,
      own,
      run.op === 'add' ? r.ck.PathOp.Union : r.ck.PathOp.Difference
    )
    own.delete()
    if (!next) continue
    merged.delete()
    merged = next
  }
  return merged
}

/** Frees what a replay made. */
export function endGeoReplay(replay: GeoReplay): void {
  replay.marks?.before?.delete()
  replay.marks?.after?.delete()
  replay.marks = undefined
}

function drawGuide(r: SkiaRenderer, canvas: Canvas, paint: Paint, g: ReplayGuide, part: number) {
  if (part <= 0) return
  if (g.type === 'line') {
    canvas.drawLine(
      g.a[0],
      g.a[1],
      g.a[0] + (g.b[0] - g.a[0]) * part,
      g.a[1] + (g.b[1] - g.a[1]) * part,
      paint
    )
    return
  }
  const [cx, cy] = g.c
  const oval = r.ck.LTRBRect(cx - g.r, cy - g.r, cx + g.r, cy + g.r)
  if (part >= 1) {
    canvas.drawOval(oval, paint)
    return
  }
  const builder = new r.ck.PathBuilder()
  arc(builder, oval, -90, 360 * part, true)
  const path = builder.detachAndDelete()
  canvas.drawPath(path, paint)
  path.delete()
}

interface Look {
  /** Construction units per screen pixel. */
  px: number
  ink: RGB
  inkAlpha: number
  showMark: boolean
  showGuides: boolean
}

function drawMarks(r: SkiaRenderer, canvas: Canvas, replay: GeoReplay, look: Look, now: number) {
  const { plan } = replay
  const marks = (replay.marks ??= {
    before: markPath(r, plan.before),
    after: markPath(r, plan.after)
  })
  const paint = new r.ck.Paint()
  paint.setAntiAlias(true)
  const ink = (alpha: number) =>
    paint.setColor(r.ck.Color4f(look.ink.r, look.ink.g, look.ink.b, look.inkAlpha * alpha))
  if (!plan.markChanged) {
    ink(1)
    if (marks.after) canvas.drawPath(marks.after, paint)
    paint.delete()
    return
  }
  // The old ink stays faint while the guides go up, and gives way to the new as it is traced.
  const fill = progress(now, plan.traceEnd, plan.fillEnd)
  const oldAlpha = 0.25 * (1 - progress(now, plan.traceStart, plan.traceEnd))
  if (marks.before && oldAlpha > 0) {
    ink(oldAlpha)
    canvas.drawPath(marks.before, paint)
  }
  if (marks.after && fill > 0) {
    ink(fill)
    canvas.drawPath(marks.after, paint)
  }
  const traced = progress(now, plan.traceStart, plan.traceEnd)
  if (traced > 0 && fill < 1) {
    paint.setStyle(r.ck.PaintStyle.Stroke)
    paint.setStrokeWidth(TRACE_WIDTH * look.px)
    paint.setStrokeJoin(r.ck.StrokeJoin.Round)
    ink(1 - fill)
    const builder = new r.ck.PathBuilder()
    for (const run of plan.after)
      for (const prims of run.outlines) addOutline(r, builder, prims, outlineLength(prims) * traced)
    const path = builder.detachAndDelete()
    canvas.drawPath(path, paint)
    path.delete()
  }
  paint.delete()
}

function drawGuides(r: SkiaRenderer, canvas: Canvas, plan: ReplayPlan, look: Look, now: number) {
  const paint = new r.ck.Paint()
  paint.setAntiAlias(true)
  paint.setStyle(r.ck.PaintStyle.Stroke)
  paint.setStrokeWidth(GUIDE_WIDTH * look.px)
  const { r: cr, g: cg, b: cb } = GEO_GUIDE_COLOR
  const guide = (alpha: number) => paint.setColor(r.ck.Color4f(cr, cg, cb, GUIDE_ALPHA * alpha))
  guide(1)
  for (const g of plan.kept) drawGuide(r, canvas, paint, g, 1)
  for (const t of plan.added) drawGuide(r, canvas, paint, t.guide, progress(now, t.start, t.end))
  const fading = 1 - progress(now, 0, plan.fadeEnd)
  if (fading > 0) {
    guide(fading)
    for (const g of plan.removed) drawGuide(r, canvas, paint, g, 1)
  }
  paint.delete()
}

function drawPoints(r: SkiaRenderer, canvas: Canvas, plan: ReplayPlan, look: Look, now: number) {
  // The joints fade again as the mark fills.
  const fade = 1 - progress(now, plan.traceEnd, plan.total)
  if (plan.points.length === 0 || fade <= 0) return
  const paint = new r.ck.Paint()
  paint.setAntiAlias(true)
  for (const point of plan.points) {
    const shown = progress(now, point.start, point.start + 120)
    if (shown <= 0) continue
    paint.setColor(r.ck.Color4f(look.ink.r, look.ink.g, look.ink.b, 0.8 * fade))
    canvas.drawCircle(point.at[0], point.at[1], POINT_RADIUS * look.px * shown, paint)
  }
  paint.delete()
}

/** One replay's frame, or false once it is over or its frame is gone. */
function drawReplay(
  r: SkiaRenderer,
  canvas: Canvas,
  graph: SceneGraph,
  replay: GeoReplay,
  now: number
): boolean {
  const frame = graph.getNode(replay.frameId)
  const elapsed = now - replay.startTime
  if (!frame || elapsed > replay.plan.total) return false
  const { plan } = replay
  const [x0, y0, x1, y1] = plan.field
  const kx = frame.width / (x1 - x0)
  const ky = frame.height / (y1 - y0)
  if (!(kx > 0 && ky > 0)) return false
  const mark = childNamed(graph, frame, GEO_MARK_NAME)
  const paint = solidOf(mark)
  const look: Look = {
    px: 1 / (r.zoom * Math.min(kx, ky)),
    ink: paint?.color ?? parseColor(MARK_INK),
    inkAlpha: (paint?.alpha ?? 1) * (mark?.opacity ?? 1),
    showMark: mark?.visible ?? true,
    showGuides: childNamed(graph, frame, GEO_CONSTRUCTION_NAME)?.visible ?? true
  }
  const ground = solidOf(frame) ?? solidOf(graph.getNode(graph.pageOf(frame.id) ?? ''))
  inNodeSpace(r, canvas, r.sceneGeometry(graph), frame, () => {
    const box = r.ck.LTRBRect(0, 0, frame.width, frame.height)
    canvas.clipRect(box, r.ck.ClipOp.Intersect, true)
    if (ground) {
      const cover = new r.ck.Paint()
      cover.setColor(r.ck.Color4f(ground.color.r, ground.color.g, ground.color.b, 1))
      canvas.drawRect(box, cover)
      cover.delete()
    }
    canvas.scale(kx, ky)
    canvas.translate(-x0, -y0)
    if (look.showMark) drawMarks(r, canvas, replay, look, elapsed)
    if (look.showGuides) drawGuides(r, canvas, plan, look, elapsed)
    drawPoints(r, canvas, plan, look, elapsed)
  })
  return true
}

/** Draws the replays on the page shown; each ends by itself. */
export function drawGeoReplays(r: SkiaRenderer, canvas: Canvas, graph: SceneGraph): void {
  const replays = r.feedback.geoReplays
  if (replays.size === 0) return
  const now = performance.now()
  for (const [id, replay] of replays) {
    if (replay.pageId === r.pageId && drawReplay(r, canvas, graph, replay, now)) continue
    endGeoReplay(replay)
    replays.delete(id)
  }
}
