import { expect, setDefaultTimeout, test } from 'bun:test'

import { FigmaAPI } from '@open-pencil/core/figma-api'
import { exportFigFile, parseFigFile } from '@open-pencil/core/io/formats/fig'
import { initCodec } from '@open-pencil/kiwi/fig/codec'
import { SceneGraph } from '@open-pencil/scene-graph'
import { readCodeLayer } from '@open-pencil/scene-graph/code-layers'
import { computeImageHash } from '@open-pencil/scene-graph/images'
import { expectDefined } from '@open-pencil/test-support/assert'
import { collectAllNodes } from '@open-pencil/test-support/fig/traversal'

import { createCodeLayer } from '#core/tools/code-layers'

/** The ID a creation answered with, or the test fails with what it answered instead. */
function madeId(result: unknown): string {
  if (result && typeof result === 'object' && 'id' in result && typeof result.id === 'string')
    return result.id
  throw new Error(`Not made: ${JSON.stringify(result)}`)
}

setDefaultTimeout(60_000)

/**
 * A code layer is a frame filled with its poster and its code in plugin data (fork, FR-F10), so
 * Figma shows the still and OpenPencil reads the code back. The app names a poster by the SHA-1
 * of its bytes, as the archive does, so nothing in the plugin data needs renaming.
 */
test('a code layer keeps its code, values, and poster through a .fig archive', async () => {
  await initCodec()
  const graph = new SceneGraph()
  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3])
  const poster = computeImageHash(png)
  graph.images.set(poster, png)
  const made = await createCodeLayer.execute(new FigmaAPI(graph), {
    name: 'Bounce',
    x: 0,
    y: 0,
    width: 220,
    height: 220,
    code: '<div class="ball"></div>',
    params_schema: {
      type: 'object',
      properties: { height: { type: 'number', minimum: 4, maximum: 80, default: 36 } }
    },
    params: { height: 50 },
    host: { poster_image: poster, poster_at_ms: 0 }
  })
  madeId(made)

  const bytes = await exportFigFile(graph)
  const read = await parseFigFile(bytes.buffer as ArrayBuffer)
  const copy = expectDefined(
    collectAllNodes(read).find((candidate) => candidate.name === 'Bounce'),
    'code layer'
  )
  expect(copy.fills[0]).toMatchObject({ type: 'IMAGE', imageHash: poster })
  expect(read.images.get(poster)).toEqual(png)
  const layer = expectDefined(readCodeLayer(copy), 'code layer field')
  expect(layer.code).toBe('<div class="ball"></div>')
  expect(layer.params).toEqual({ height: 50 })
  expect(layer.poster?.imageHash).toBe(poster)
})
