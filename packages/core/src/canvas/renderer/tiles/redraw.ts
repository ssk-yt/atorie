import type { RenderChunkIndex } from '#core/canvas/renderer/chunks'
import type { SkiaRenderer } from '#core/canvas/renderer/skia'

import type { TileCostModel } from './cost'
import {
  exactTileLevel,
  tileKeysForWorldBounds,
  type TileWorldBounds,
  tileWorldBounds
} from './geometry'
import { tileChunks } from './render'

/** The part of the page on screen. */
export function viewportBounds(renderer: SkiaRenderer): TileWorldBounds {
  const { panX, panY, zoom, viewportWidth, viewportHeight } = renderer
  return {
    minX: -panX / zoom,
    minY: -panY / zoom,
    maxX: (-panX + viewportWidth) / zoom,
    maxY: (-panY + viewportHeight) / zoom
  }
}

function overlap(a: TileWorldBounds, b: TileWorldBounds): boolean {
  return a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY
}

/** About how long the tiles on screen over `areas` take to render again, in ms, by `costs`. */
export function redrawCostOf(
  renderer: SkiaRenderer,
  pageId: string,
  index: RenderChunkIndex,
  costs: TileCostModel,
  areas: readonly TileWorldBounds[]
): number {
  const level = exactTileLevel(renderer.zoom * renderer.dpr)
  let cost = 0
  for (const key of tileKeysForWorldBounds(pageId, level, viewportBounds(renderer))) {
    const tile = tileWorldBounds(key)
    if (areas.some((area) => overlap(area, tile))) {
      cost += costs.estimate(key, tileChunks(index, key).length)
    }
  }
  return cost
}
