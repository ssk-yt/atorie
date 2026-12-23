import { expect, test } from 'bun:test'

import * as Y from 'yjs'

import { exportFigFile, parseFigFile, populateFigPage } from '@open-pencil/core/io/formats/fig'
import { initCodec } from '@open-pencil/kiwi/fig/codec'
import { SceneGraph } from '@open-pencil/scene-graph'
import { expectDefined } from '@open-pencil/test-support/assert'

import {
  settleGraphSync,
  withSyncedStores,
  type SyncedStores
} from '#tests/helpers/collab/synced-stores'
import { connectYDocs } from '#tests/helpers/yjs'

/** Three pages: the second and third use components of the third, one nested in another. */
async function threePages(): Promise<ArrayBuffer> {
  await initCodec()
  const graph = new SceneGraph()
  graph.createNode('RECTANGLE', graph.getPages()[0].id, { name: 'cover' })
  const second = graph.addPage('Second').id
  const third = graph.addPage('Third').id
  const icon = graph.createNode('COMPONENT', third, { name: 'Icon' })
  graph.createNode('RECTANGLE', icon.id, { name: 'mark' })
  const shelf = graph.createNode('FRAME', third, { name: 'Shelf' })
  graph.createNode('TEXT', shelf.id, { name: 'heading', text: 'Buttons' })
  const button = graph.createNode('COMPONENT', shelf.id, { name: 'Button' })
  graph.createNode('TEXT', button.id, { name: 'label', text: 'OK' })
  graph.createInstance(icon.id, button.id, { name: 'icon' })
  graph.createNode('TEXT', shelf.id, { name: 'footer', text: 'End' })
  const card = graph.createNode('FRAME', second, { name: 'Card' })
  graph.createNode('TEXT', card.id, { name: 'title', text: 'Hello' })
  graph.createInstance(button.id, card.id, { name: 'ok' })
  graph.createInstance(button.id, third, { name: 'sample' })
  const bytes = await exportFigFile(graph)
  return bytes.slice().buffer as ArrayBuffer
}

/** The layers under a layer by name, and the name of the layer each copy follows. */
function outline(graph: SceneGraph, id: string): unknown {
  return graph.getChildren(id).map((node) => {
    const source = node.componentId ? graph.getNode(node.componentId)?.name : undefined
    return [node.name, node.text, source, outline(graph, node.id)]
  })
}
const pages = (graph: SceneGraph) =>
  graph.getPages().map((page) => [page.name, outline(graph, page.id)])
const pageNamed = (graph: SceneGraph, name: string) =>
  expectDefined(
    graph.getPages().find((page) => page.name === name),
    name
  ).id
const layerNamed = (graph: SceneGraph, name: string) =>
  expectDefined(
    [...graph.getAllNodes()].find((node) => node.name === name),
    name
  )

test('a page someone in the room has visited is read from the file without its layers twice', async () => {
  const bytes = await threePages()
  const whole = await parseFigFile(bytes.slice(0))

  await withSyncedStores(
    async ({ hostStore, peerStore, hostSync, peerSync, hostDoc, peerDoc }) => {
      // As a tab opens a document: its other pages are read once someone visits them.
      hostStore.replaceGraph(await parseFigFile(bytes.slice(0), { populate: 'first-page' }))
      peerStore.replaceGraph(await parseFigFile(bytes.slice(0), { populate: 'first-page' }))
      const [host, peer] = [hostStore.graph, peerStore.graph]
      hostSync.syncAllNodesToYjs()
      // The second page brings the third's components with it, but not the rest of the third.
      populateFigPage(host, pageNamed(host, 'Second'))
      await settleGraphSync()
      host.updateNode(layerNamed(host, 'title').id, { text: 'Changed' })
      await settleGraphSync()

      const disconnect = connectYDocs(hostDoc, peerDoc)
      await settleGraphSync()
      peerSync.dropLayersOutsideRoom()
      populateFigPage(peer, pageNamed(peer, 'Second'))
      await settleGraphSync()
      expect(pages(peer)).toEqual(pages(host))
      expect(layerNamed(peer, 'title').text).toBe('Changed')

      // The third page's own layers join the components of it the room had.
      populateFigPage(peer, pageNamed(peer, 'Third'))
      await settleGraphSync()
      populateFigPage(host, pageNamed(host, 'Third'))
      await settleGraphSync()
      layerNamed(whole, 'title').text = 'Changed'
      expect(pages(peer)).toEqual(pages(whole))
      expect(pages(host)).toEqual(pages(whole))
      disconnect()
    },
    { connectImmediately: false, bindGraphEvents: true, fromStoredFile: true }
  )
})

/** A document as a save writes it. */
async function saved(graph: SceneGraph): Promise<ArrayBuffer> {
  const bytes = await exportFigFile(graph)
  return bytes.slice().buffer as ArrayBuffer
}

const PAGE_NAMES = ['Page 1', 'Second', 'Third']
/** Which page the room was shared from, and which one the next tab was left on. */
const OPENINGS = PAGE_NAMES.flatMap((shared) => PAGE_NAMES.map((left) => [shared, left] as const))

/** A stored document opened on one page, its other pages unread, as a tab opens it. */
async function openedOn(bytes: ArrayBuffer, page: string): Promise<SceneGraph> {
  const graph = await parseFigFile(bytes.slice(0), { populate: 'none' })
  populateFigPage(graph, pageNamed(graph, page))
  return graph
}

/**
 * A tab joining a room that has its document, as the session does once the room has arrived:
 * what it holds is settled with the room, and the pages it has not read stay in its file.
 */
async function join({ hostDoc, peerDoc, peerSync }: SyncedStores): Promise<() => void> {
  const disconnect = connectYDocs(hostDoc, peerDoc)
  await settleGraphSync()
  peerSync.syncHeldBackEdits()
  peerSync.dropLayersOutsideRoom()
  await settleGraphSync()
  return disconnect
}

const ROOM = { connectImmediately: false, bindGraphEvents: true, fromStoredFile: true } as const

test.each(OPENINGS)(
  'a room shared from %s and a tab left on %s keep every page once',
  async (shared, left) => {
    const bytes = await threePages()
    const whole = pages(await parseFigFile(bytes.slice(0)))
    await withSyncedStores(async (stores) => {
      stores.hostStore.replaceGraph(await openedOn(bytes, shared))
      stores.hostSync.syncAllNodesToYjs()
      stores.peerStore.replaceGraph(await openedOn(bytes, left))
      const disconnect = await join(stores)
      const graphs = [stores.hostStore.graph, stores.peerStore.graph]
      // The tab still shows the page it was left on.
      const [, peer] = graphs
      const page = whole.find(([name]) => name === left)
      expect([left, outline(peer, pageNamed(peer, left))]).toEqual(expectDefined(page, left))

      for (const graph of graphs)
        expect(pages(await parseFigFile(await saved(graph)))).toEqual(whole)
      for (const graph of graphs) {
        for (const name of PAGE_NAMES) populateFigPage(graph, pageNamed(graph, name))
        await settleGraphSync()
      }
      for (const graph of graphs) expect(pages(graph)).toEqual(whole)
      disconnect()
    }, ROOM)
  }
)

test('a save keeps what others changed and deleted on pages this tab has not read', async () => {
  const bytes = await threePages()
  await withSyncedStores(async (stores) => {
    stores.hostStore.replaceGraph(await openedOn(bytes, 'Third'))
    const host = stores.hostStore.graph
    stores.hostSync.syncAllNodesToYjs()
    host.updateNode(layerNamed(host, 'heading').id, { text: 'Changed' })
    host.deleteNode(layerNamed(host, 'footer').id)
    await settleGraphSync()
    stores.peerStore.replaceGraph(await openedOn(bytes, 'Page 1'))
    const disconnect = await join(stores)
    const written = await parseFigFile(await saved(stores.peerStore.graph))
    expect(pages(written)).toEqual(pages(await parseFigFile(await saved(host))))
    expect(layerNamed(written, 'heading').text).toBe('Changed')
    expect([...written.getAllNodes()].some((node) => node.name === 'footer')).toBe(false)
    disconnect()
  }, ROOM)
})

/** Opens the file in the room, on the page the tab was left on, and saves it. */
async function reopened(bytes: ArrayBuffer, left: string, room: Y.Doc): Promise<ArrayBuffer> {
  const written: ArrayBuffer[] = []
  await withSyncedStores(async ({ peerStore, peerSync, peerDoc }) => {
    peerStore.replaceGraph(await openedOn(bytes, left))
    if (room.getMap('nodes').size === 0) {
      peerSync.syncAllNodesToYjs()
      Y.applyUpdate(room, Y.encodeStateAsUpdate(peerDoc))
    }
    const disconnect = connectYDocs(room, peerDoc)
    peerSync.syncHeldBackEdits()
    peerSync.dropLayersOutsideRoom()
    await settleGraphSync()
    written.push(await saved(peerStore.graph))
    disconnect()
  }, ROOM)
  return expectDefined(written[0], 'the saved file')
}

test('opening and saving again and again in one room changes nothing', async () => {
  let bytes = await threePages()
  const whole = pages(await parseFigFile(bytes.slice(0)))
  // The room outlives its tabs, as its saved copy does.
  const room = new Y.Doc()
  for (const left of ['Page 1', 'Second', 'Third', 'Second', 'Page 1']) {
    bytes = await reopened(bytes, left, room)
    expect(pages(await parseFigFile(bytes.slice(0)))).toEqual(whole)
  }
  room.destroy()
})
