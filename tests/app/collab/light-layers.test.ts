import { describe, expect, test } from 'bun:test'

import * as Y from 'yjs'

import { decodeNodeFromYjs, ROOM_FIELD_DEFAULTS } from '@open-pencil/collab'
import { SceneGraph, type SceneNode } from '@open-pencil/scene-graph'
import { expectDefined, getNodeOrThrow } from '@open-pencil/test-support/assert'

import {
  settleGraphSync,
  withSyncedStores,
  type SyncedStores
} from '#tests/helpers/collab/synced-stores'

const bound = { bindGraphEvents: true }

const pageOf = (graph: SceneGraph) => expectDefined(graph.getPages()[0], 'first page').id
const roomLayer = (doc: Y.Doc, id: string) =>
  expectDefined(doc.getMap<Y.Map<unknown>>('nodes').get(id), `${id} in the room`)

/** Everything a layer holds but its drawn picture, which no room carries. */
function fieldsOf(graph: SceneGraph, id: string) {
  const node = getNodeOrThrow(graph, id)
  // Which fields were edited since the file is each peer's own note; taking an edit adds the picture.
  return { ...node, textPicture: null, source: { ...node.source, editedFields: [] } }
}

/** A value other than `value`, of its kind, for a field nobody reads while the test runs. */
function otherThan(key: string, value: unknown): unknown {
  if (key === 'styleRuns') return [{ start: 0, length: 1, style: { fontWeight: 700 } }]
  if (typeof value === 'number') return value + 1
  if (typeof value === 'boolean') return !value
  if (typeof value === 'string') return `${value}X`
  if (Array.isArray(value)) return [{ other: 1 }]
  return value === null ? { other: 1 } : { ...(value as object), other: 1 }
}

/** Fields whose values other fields' meaning or the tree depends on, set by tests of their own. */
const STRUCTURED = new Set(['source', 'instanceOverrides', 'vectorNetwork', 'internalOnly'])
const SIMPLE_FIELDS = Object.keys(ROOM_FIELD_DEFAULTS).filter(
  (key) => !STRUCTURED.has(key) && !key.endsWith('Geometry')
)

/** A peer that joins now, from a file that says `stale` about every layer it holds. */
function lateJoiner(doc: Y.Doc, id: string): Partial<SceneNode> {
  const late = new Y.Doc()
  Y.applyUpdate(late, Y.encodeStateAsUpdate(doc))
  return decodeNodeFromYjs(roomLayer(late, id))
}

async function shared(stores: SyncedStores, type: SceneNode['type'] = 'RECTANGLE') {
  stores.hostSync.syncAllNodesToYjs()
  const { graph } = stores.hostStore
  graph.createNode(type, pageOf(graph), { id: 'layer:1' })
  await settleGraphSync()
  return { host: graph, peer: stores.peerStore.graph, layer: roomLayer(stores.hostDoc, 'layer:1') }
}

describe('light layers in a room', () => {
  test('a new layer takes only what it sets, and reads the same on the other side', async () => {
    await withSyncedStores(async (stores) => {
      const { host, peer, layer } = await shared(stores)
      expect(layer.has('id')).toBe(false)
      expect(layer.has('opacity')).toBe(false)
      expect(layer.size).toBeLessThan(20)
      expect(fieldsOf(peer, 'layer:1')).toEqual(fieldsOf(host, 'layer:1'))
    }, bound)
  })

  test('every field reaches the other side when it is set, and when it goes back', async () => {
    await withSyncedStores(async (stores) => {
      const { host, peer, layer } = await shared(stores)
      for (const key of SIMPLE_FIELDS) {
        const standard = ROOM_FIELD_DEFAULTS[key]
        for (const value of [otherThan(key, standard), standard]) {
          host.updateNode('layer:1', { [key]: structuredClone(value) })
          await settleGraphSync()
          const here = Reflect.get(getNodeOrThrow(host, 'layer:1'), key)
          expect([key, layer.get(key)]).toEqual([key, here])
          expect([key, Reflect.get(getNodeOrThrow(peer, 'layer:1'), key)]).toEqual([key, here])
        }
      }
      expect(fieldsOf(peer, 'layer:1')).toEqual(fieldsOf(host, 'layer:1'))
    }, bound)
  })

  test('what the room leaves out wins over another value in a file', async () => {
    await withSyncedStores(
      async (stores) => {
        const { hostStore, peerStore, hostDoc, peerDoc, hostSync } = stores
        hostSync.syncAllNodesToYjs()
        hostStore.graph.createNode('RECTANGLE', pageOf(hostStore.graph), { id: 'layer:1' })
        await settleGraphSync()
        peerStore.graph.createNode('RECTANGLE', pageOf(peerStore.graph), {
          id: 'layer:1',
          opacity: 0.5,
          dashPattern: [4]
        })
        Y.applyUpdate(peerDoc, Y.encodeStateAsUpdate(hostDoc))
        const { opacity, dashPattern } = getNodeOrThrow(peerStore.graph, 'layer:1')
        expect({ opacity, dashPattern }).toEqual({ opacity: 1, dashPattern: [] })
      },
      { connectImmediately: false, bindGraphEvents: true }
    )
  })

  test('a field missing from a full layer, which its writer did not know, stays the file’s', () => {
    const doc = new Y.Doc()
    const layer = new Y.Map<unknown>(Object.entries({ id: 'layer:1', type: 'TEXT', x: 1 }))
    doc.getMap<Y.Map<unknown>>('nodes').set('layer:1', layer)
    expect('opacity' in decodeNodeFromYjs(layer)).toBe(false)
  })

  test('a layer from before keeps every field it has, and takes edits as it did', async () => {
    await withSyncedStores(async (stores) => {
      const { host, peer, layer } = await shared(stores)
      stores.hostDoc.transact(() => {
        for (const [key, value] of Object.entries(ROOM_FIELD_DEFAULTS)) {
          if (!layer.has(key)) layer.set(key, structuredClone(value))
        }
        layer.set('id', 'layer:1')
      })
      const size = layer.size
      host.updateNode('layer:1', { opacity: 0.25 })
      await settleGraphSync()
      expect(layer.size).toBe(size)
      expect(getNodeOrThrow(peer, 'layer:1').opacity).toBe(0.25)
    }, bound)
  })

  test('apps from before light layers make the same layer, whatever its kind', async () => {
    for (const type of ['TEXT', 'RECTANGLE', 'LINE', 'VECTOR', 'FRAME', 'ELLIPSE'] as const) {
      await withSyncedStores(async (stores) => {
        const { host, layer } = await shared(stores, type)
        host.updateNode('layer:1', { fills: [] })
        await settleGraphSync()
        // They take the fields that are there, over the defaults of the layer's kind.
        const before = new SceneGraph()
        before.createNodeWithId('layer:1', type, null, {
          ...Object.fromEntries([...layer.entries()].filter(([, v]) => !(v instanceof Y.Map))),
          childIds: []
        })
        const made = fieldsOf(before, 'layer:1')
        const here = fieldsOf(host, 'layer:1')
        for (const key of [...Object.keys(ROOM_FIELD_DEFAULTS), 'fills', 'strokeAlign', 'name']) {
          expect([key, Reflect.get(made, key)]).toEqual([key, Reflect.get(here, key)])
        }
      }, bound)
    }
  })

  test('someone who joins later reads a value that went back to the default', async () => {
    await withSyncedStores(async (stores) => {
      const { host } = await shared(stores)
      host.updateNode('layer:1', { opacity: 0.5 })
      await settleGraphSync()
      host.updateNode('layer:1', { opacity: 1 })
      await settleGraphSync()
      expect(lateJoiner(stores.hostDoc, 'layer:1')).toMatchObject({ opacity: 1, locked: false })
    }, bound)
  })

  test('the values a room relies on never change', () => {
    // Rooms already written leave these fields out: a new default is written, never put here.
    const hash = new Bun.CryptoHasher('sha256').update(JSON.stringify(ROOM_FIELD_DEFAULTS))
    expect(hash.digest('hex').slice(0, 16)).toMatchInlineSnapshot(`"7696f1ba0c3afb71"`)
  })
})

describe('text shapes of a stored file', () => {
  /** One glyph whose outline alone is past what a room takes of a file's shapes. */
  const glyphs = (bytes: number) => [
    { commandsBlob: new Uint8Array(bytes), x: 0, y: 12, fontSize: 12 }
  ]
  const BIG = 2 * 1024 * 1024
  const stored = { bindGraphEvents: true, fromStoredFile: true, connectImmediately: false }

  function openFile(graph: SceneGraph, bytes: number) {
    graph.applyImportedStateDuring(() => {
      const node = graph.createNode('TEXT', pageOf(graph), {
        id: 'text:1',
        text: 'Saved',
        derivedTextGlyphs: glyphs(bytes)
      })
      // The file's own copy of the shapes, which saving writes back while the text is unchanged.
      const rawNodeFields = { derivedTextData: { glyphs: [{ commandsBlob: 1 }] } }
      graph.updateNode(node.id, {
        source: { ...node.source, fig: { ...node.source.fig, rawNodeFields } }
      })
    })
  }
  // A light layer leaves out a source that is the default one.
  const holdsFileShapes = (source: unknown) =>
    'derivedTextData' in ((source as SceneNode['source'] | undefined)?.fig.rawNodeFields ?? {})

  async function join(
    { hostStore, peerStore, hostDoc, peerDoc, hostSync }: SyncedStores,
    bytes: number
  ) {
    openFile(hostStore.graph, bytes)
    openFile(peerStore.graph, bytes)
    hostSync.syncAllNodesToYjs()
    await settleGraphSync()
    const send = () => Y.applyUpdate(peerDoc, Y.encodeStateAsUpdate(hostDoc))
    send()
    return {
      host: hostStore.graph,
      peer: peerStore.graph,
      layer: roomLayer(hostDoc, 'text:1'),
      send
    }
  }

  test('go to the room when they fit', async () => {
    await withSyncedStores(async (stores) => {
      const { layer } = await join(stores, 100)
      expect(layer.has('derivedTextGlyphs')).toBe(true)
      expect(holdsFileShapes(layer.get('source'))).toBe(true)
    }, stored)
  })

  test('stay in the file past that, through a move, until the text changes', async () => {
    await withSyncedStores(async (stores) => {
      const { host, peer, layer, send } = await join(stores, BIG)
      expect(Y.encodeStateAsUpdate(stores.hostDoc).byteLength).toBeLessThan(10_000)
      expect(getNodeOrThrow(peer, 'text:1').derivedTextGlyphs).toHaveLength(1)
      expect(holdsFileShapes(layer.get('source'))).toBe(false)
      expect(holdsFileShapes(getNodeOrThrow(peer, 'text:1').source)).toBe(true)

      host.updateNode('text:1', { x: 40 })
      await settleGraphSync()
      send()
      expect(layer.has('derivedTextGlyphs')).toBe(false)
      expect(getNodeOrThrow(peer, 'text:1')).toMatchObject({ x: 40, text: 'Saved' })
      expect(getNodeOrThrow(peer, 'text:1').derivedTextGlyphs).toHaveLength(1)

      host.updateNode('text:1', { text: 'Edited', derivedTextGlyphs: null })
      await settleGraphSync()
      send()
      expect(getNodeOrThrow(peer, 'text:1')).toMatchObject({
        text: 'Edited',
        derivedTextGlyphs: null
      })
    }, stored)
  })

  test('of a text edited before its tab shares the document reach the room', async () => {
    await withSyncedStores(async ({ hostStore, peerStore, hostDoc, peerDoc, hostSync }) => {
      openFile(hostStore.graph, BIG)
      openFile(peerStore.graph, BIG)
      hostStore.graph.updateNode('text:1', { text: 'Edited' })
      hostStore.graph.updateNode('text:1', { derivedTextGlyphs: [...glyphs(BIG), ...glyphs(8)] })
      await settleGraphSync()
      hostSync.syncAllNodesToYjs()
      Y.applyUpdate(peerDoc, Y.encodeStateAsUpdate(hostDoc))
      const text = getNodeOrThrow(peerStore.graph, 'text:1')
      expect(text.text).toBe('Edited')
      expect(text.derivedTextGlyphs).toHaveLength(2)
      expect(holdsFileShapes(text.source)).toBe(false)
    }, stored)
  })

  test('reach the room once an edit makes others', async () => {
    await withSyncedStores(async (stores) => {
      const { host, peer, layer, send } = await join(stores, BIG)
      host.updateNode('text:1', { derivedTextGlyphs: [...glyphs(8), ...glyphs(8)] })
      await settleGraphSync()
      send()
      expect(getNodeOrThrow(peer, 'text:1').derivedTextGlyphs).toHaveLength(2)
      // The file's copy is of the text before; it stays behind, through later edits too.
      expect(holdsFileShapes(layer.get('source'))).toBe(false)
      expect(holdsFileShapes(getNodeOrThrow(peer, 'text:1').source)).toBe(false)
      host.updateNode('text:1', { x: 60 })
      await settleGraphSync()
      send()
      expect(holdsFileShapes(layer.get('source'))).toBe(false)
      expect(getNodeOrThrow(peer, 'text:1')).toMatchObject({ x: 60 })
    }, stored)
  })
})
