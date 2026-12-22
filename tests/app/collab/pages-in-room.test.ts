import { expect, test } from 'bun:test'

import { exportFigFile, parseFigFile, populateFigPage } from '@open-pencil/core/io/formats/fig'
import { initCodec } from '@open-pencil/kiwi/fig/codec'
import { SceneGraph } from '@open-pencil/scene-graph'
import { expectDefined } from '@open-pencil/test-support/assert'

import { settleGraphSync, withSyncedStores } from '#tests/helpers/collab/synced-stores'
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
