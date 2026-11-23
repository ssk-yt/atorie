import type { CodeLayer } from '@open-pencil/scene-graph/code-layers'
import { shaderFramePixels } from '@open-pencil/scene-graph/shaders'
import { errorMessage } from '@open-pencil/std/errors'

import type { CodeLayerLog, CodeLayerStill } from './runtime/frame'
import { loadCodeLayerFrames } from './runtime/load'

/** What running a layer's code before it is kept found. */
export type CodeLayerCheck =
  | { ok: true; still: CodeLayerStill; logs: CodeLayerLog[] }
  | { ok: false; detail: string; logs: CodeLayerLog[] }

/**
 * Where checks run: inside the window and drawn, though nobody can see it, since an engine slows
 * the frames of a cross-origin frame it thinks is off screen, which the still waits for.
 */
function stage(): HTMLElement {
  const element = document.createElement('div')
  element.dataset.codeLayerCheck = ''
  element.style.cssText =
    'position:fixed;left:0;top:0;opacity:0.01;pointer-events:none;z-index:-1;contain:strict;overflow:hidden;width:1px;height:1px'
  document.body.append(element)
  return element
}

/**
 * Runs `layer`'s code once at `size` before it is kept (docs/03 §1.3): the code must be ready in
 * time and throw nothing first. Then it takes the poster at `atMs`, drawn at twice the size as
 * shader frames are, for sharp screens.
 */
export async function checkCodeLayer(
  layer: Pick<CodeLayer, 'code' | 'importmapOrigins' | 'params'>,
  size: { width: number; height: number },
  atMs = 0
): Promise<CodeLayerCheck> {
  const { mountCodeLayerFrame } = await loadCodeLayerFrames()
  const container = stage()
  const frame = mountCodeLayerFrame(container, layer, size)
  try {
    await frame.ready
  } catch (error) {
    const detail = errorMessage(error)
    frame.dispose()
    container.remove()
    return { ok: false, detail, logs: [...frame.logs] }
  }
  const pixels = shaderFramePixels(size)
  const still = await frame.capture(atMs, pixels.width / Math.max(size.width, 1))
  const logs = [...frame.logs]
  frame.dispose()
  container.remove()
  return { ok: true, still, logs }
}
