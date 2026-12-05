import type { GeoConstruction } from '@open-pencil/scene-graph/geo-logo'

import { exactPathData, runs } from './outline'
import { shapesBox, type Resolved } from './resolve'

/* `geo_svg` (fork, docs/03 §1.6): the mark as exact SVG, arcs and straight lines only. */

export const MARK_INK = '#1D1B16'

const n = (value: number) => {
  const text = value.toFixed(4).replace(/\.?0+$/, '')
  return text === '-0' ? '0' : text
}

/**
 * The mark as SVG in construction coordinates. Shapes paint in order: with no cut, each run of add
 * shapes is one nonzero path; with cuts, a mask lays and removes ink so the result is one flat
 * colour on a transparent ground.
 */
export function markSVG(
  construction: GeoConstruction,
  resolved: Resolved,
  view: 'field' | 'mark' = 'field',
  fill = MARK_INK
): string | null {
  const box = shapesBox(resolved.shapes)
  if (!box) return null
  let [x0, y0, x1, y1] = construction.field
  if (view === 'mark') {
    const pad = 0.04 * Math.max(box[2] - box[0], box[3] - box[1])
    ;[x0, y0, x1, y1] = [box[0] - pad, box[1] - pad, box[2] + pad, box[3] + pad]
  }
  const viewBox = `${n(x0)} ${n(y0)} ${n(x1 - x0)} ${n(y1 - y0)}`
  const parts = runs(resolved.shapes)
  const inked = parts.slice(parts.findIndex((run) => run.op === 'add'))
  if (inked.length === 0 || inked[0].op !== 'add') return null
  let body: string
  if (inked.every((run) => run.op === 'add')) {
    body = inked
      .map((run) => `<path d="${exactPathData(run.outlines)}" fill="${fill}" fill-rule="nonzero"/>`)
      .join('')
  } else {
    const rect = `x="${n(x0)}" y="${n(y0)}" width="${n(x1 - x0)}" height="${n(y1 - y0)}"`
    const mask = inked
      .map(
        (run) =>
          `<path d="${exactPathData(run.outlines)}" fill="${run.op === 'add' ? '#fff' : '#000'}" fill-rule="nonzero"/>`
      )
      .join('')
    body =
      `<mask id="mark" maskUnits="userSpaceOnUse" ${rect}><rect ${rect} fill="#000"/>${mask}</mask>` +
      `<rect ${rect} fill="${fill}" mask="url(#mark)"/>`
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}">${body}</svg>`
}
