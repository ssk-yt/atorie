import type { GeoConstruction } from '@open-pencil/scene-graph/geo-logo'

import type { RGBAImage } from '#core/io/formats/raster/pixels'

import { coverage } from './raster'
import { shapesBox, type Box, type Resolved } from './resolve'
import { MARK_INK } from './svg'

/*
 * `geo_preview` (fork, docs/03 §1.6): one sheet to judge a mark by, as the prototype's render and
 * icon commands showed it: large, small, reversed out, and on app-icon tiles.
 */

export const PREVIEW_WIDTH = 1200
export const PREVIEW_HEIGHT = 650

const SHEET = '#F4F2EC'
const PAPER = '#FFFFFF'
const DARK = '#1D1B16'
const TILE_EDGE = '#D8D4CA'
/** An iOS-like tile's corner radius, as a share of its size. */
const TILE_CORNER = 0.2237
const SMALL_SIZES = [96, 48, 32, 24, 16]
const TILE_SIZES = [180, 120, 60, 40, 29]

/** Where the sheet puts each part, for the tool's description. */
export const PREVIEW_LAYOUT =
  'top left: the mark large (400px); next to it reversed out (260px); top right: 96, 48, 32, 24 and ' +
  '16px, dark on light above and reversed below; bottom: app-icon tiles at 180, 120, 60, 40 and ' +
  '29px, light mark on a dark tile on the left and dark on a light tile on the right'

type RGB = [number, number, number]

const rgb = (hex: string): RGB => {
  const n = Number.parseInt(hex.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

class Sheet {
  readonly data: Uint8Array

  constructor(
    readonly width: number,
    readonly height: number
  ) {
    this.data = new Uint8Array(width * height * 4)
  }

  /** Lay `colour` over the pixel at (x, y), covering `share` (0–1) of it. */
  blend(x: number, y: number, colour: RGB, share: number): void {
    if (share <= 0 || x < 0 || y < 0 || x >= this.width || y >= this.height) return
    const i = (y * this.width + x) * 4
    for (let c = 0; c < 3; c++)
      this.data[i + c] = Math.round(this.data[i + c] * (1 - share) + colour[c] * share)
    this.data[i + 3] = 255
  }

  rect(x: number, y: number, w: number, h: number, colour: RGB): void {
    for (let py = y; py < y + h; py++)
      for (let px = x; px < x + w; px++) this.blend(px, py, colour, 1)
  }

  /** A rounded square, its edge antialiased; `edge` draws a 1px outline in another colour. */
  tile(x: number, y: number, s: number, colour: RGB, edge?: RGB): void {
    const r = TILE_CORNER * s
    const half = s / 2
    for (let py = y; py < y + s; py++) {
      for (let px = x; px < x + s; px++) {
        const dx = Math.max(Math.abs(px + 0.5 - x - half) - (half - r), 0)
        const dy = Math.max(Math.abs(py + 0.5 - y - half) - (half - r), 0)
        const outside = Math.hypot(dx, dy) - r
        const share = Math.min(1, Math.max(0, 0.5 - outside))
        if (edge) {
          this.blend(px, py, edge, share)
          this.blend(px, py, colour, Math.min(1, Math.max(0, -0.5 - outside)))
        } else {
          this.blend(px, py, colour, share)
        }
      }
    }
  }

  /** The mark, `fit` filling an `s`-pixel square at (x, y) less `margin` pixels on every side. */
  mark(resolved: Resolved, fit: Box, x: number, y: number, s: number, margin: number, ink: RGB) {
    const inner = s - 2 * margin
    const k = inner / Math.max(fit[2] - fit[0], fit[3] - fit[1], 1e-9)
    const view = {
      x0: (fit[0] + fit[2]) / 2 - s / 2 / k,
      y0: (fit[1] + fit[3]) / 2 - s / 2 / k,
      k
    }
    const cover = coverage(resolved.shapes, view, s, s, s >= 200 ? 2 : 4)
    for (let py = 0; py < s; py++)
      for (let px = 0; px < s; px++) this.blend(x + px, y + py, ink, cover[py * s + px] / 255)
  }
}

/**
 * The preview sheet, or null when there is no ink. With `tile` 'field' the construction's field is
 * the icon tile, so the mark keeps the size and place it was drawn at; otherwise it is fitted.
 */
export function previewSheet(
  construction: GeoConstruction,
  resolved: Resolved,
  tile: 'fit' | 'field' = 'fit'
): RGBAImage | null {
  const box = shapesBox(resolved.shapes)
  if (!box) return null
  const sheet = new Sheet(PREVIEW_WIDTH, PREVIEW_HEIGHT)
  const ink = rgb(MARK_INK)
  const paper = rgb(PAPER)
  const dark = rgb(DARK)
  sheet.rect(0, 0, PREVIEW_WIDTH, PREVIEW_HEIGHT, rgb(SHEET))
  sheet.rect(20, 20, 400, 400, paper)
  sheet.mark(resolved, box, 20, 20, 400, 24, ink)
  sheet.rect(440, 20, 260, 260, dark)
  sheet.mark(resolved, box, 440, 20, 260, 30, paper)
  sheet.rect(720, 20, 460, 120, paper)
  sheet.rect(720, 160, 460, 120, dark)
  let x = 736
  for (const s of SMALL_SIZES) {
    const top = Math.round((120 - s) / 2)
    sheet.mark(resolved, box, x, 20 + top, s, 0, ink)
    sheet.mark(resolved, box, x, 160 + top, s, 0, paper)
    x += s + 24
  }
  const fit = tile === 'field' ? construction.field : box
  for (const [row, ground, mark, edge] of [
    [0, dark, paper, undefined],
    [1, paper, ink, rgb(TILE_EDGE)]
  ] as const) {
    let tx = row === 0 ? 20 : 600
    for (const s of TILE_SIZES) {
      const ty = 450 + Math.round((180 - s) / 2)
      sheet.tile(tx, ty, s, ground, edge)
      sheet.mark(resolved, fit, tx, ty, s, tile === 'field' ? 0 : Math.round(0.18 * s), mark)
      tx += s + 24
    }
  }
  return { width: sheet.width, height: sheet.height, data: sheet.data }
}
