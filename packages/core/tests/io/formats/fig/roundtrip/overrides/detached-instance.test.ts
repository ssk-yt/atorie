import { beforeAll, expect, test } from 'bun:test'

import { exportFigFile, parseFigFile } from '@open-pencil/core/io/formats/fig'
import { initCodec } from '@open-pencil/kiwi/fig/codec'
import { SceneGraph } from '@open-pencil/scene-graph'
import { recordInstanceOverride } from '@open-pencil/scene-graph/instances'
import { expectDefined } from '@open-pencil/test-support/assert'

beforeAll(async () => {
  await initCodec()
})

function cardWithTag() {
  const graph = new SceneGraph()
  const page = graph.getPages()[0].id
  const tag = graph.createNode('COMPONENT', page, { name: 'Tag', width: 80, height: 24 })
  graph.createNode('TEXT', tag.id, { name: 'Label', text: 'Tag', fontSize: 12 })
  const card = graph.createNode('COMPONENT', page, {
    name: 'Card',
    width: 200,
    height: 100,
    y: 200
  })
  const nested = expectDefined(graph.createInstance(tag.id, card.id))
  const [nestedLabel] = graph.getChildren(nested.id)
  graph.updateNode(nestedLabel.id, { text: 'Práctica guiada' })
  recordInstanceOverride(graph, nestedLabel.id, ['text'])
  return { graph, page, card }
}

test('a detached instance keeps the text its component gave a nested instance', async () => {
  const { graph, page, card } = cardWithTag()
  const instance = expectDefined(graph.createInstance(card.id, page, { y: 400 }))
  graph.detachInstance(instance.id)
  const [tagCopy] = graph.getChildren(instance.id)
  expect(graph.getChildren(tagCopy.id)[0].text).toBe('Práctica guiada')

  const reopened = await parseFigFile((await exportFigFile(graph)).slice().buffer)
  const frame = expectDefined(
    [...reopened.getAllNodes()].find((node) => node.type === 'FRAME' && node.name === 'Card'),
    'reopened detached card'
  )
  const [reopenedTag] = reopened.getChildren(frame.id)
  expect(reopenedTag.type).toBe('INSTANCE')
  expect(reopened.getChildren(reopenedTag.id)[0].text).toBe('Práctica guiada')
})

/** The layers under `id`, each with its id, by depth. */
function outline(graph: SceneGraph, id: string): string[] {
  return graph
    .getChildren(id)
    .flatMap((child) => [`${child.type} ${child.name} ${child.id}`, ...outline(graph, child.id)])
}

const reopen = async (graph: SceneGraph) =>
  parseFigFile((await exportFigFile(graph)).slice().buffer)

test('an instance detached in an opened file keeps its layers, under the ids they had', async () => {
  const { graph, page, card } = cardWithTag()
  graph.createNode('RECTANGLE', card.id, { name: 'Back' })
  const instance = expectDefined(graph.createInstance(card.id, page, { y: 400 }))
  const opened = await reopen(graph)
  opened.detachInstance(instance.id)
  const before = outline(opened, instance.id)
  expect(before).toHaveLength(3)

  const saved = await reopen(opened)
  expect(saved.getNode(instance.id)?.type).toBe('FRAME')
  expect(outline(saved, instance.id)).toEqual(before)
  // And again, from a file that already names them, with one of them gone elsewhere.
  const back = expectDefined(saved.getChildren(instance.id).find((node) => node.name === 'Back'))
  saved.reparentNode(back.id, page)
  const again = await reopen(saved)
  expect(again.getNode(back.id)?.parentId).toBe(page)
  expect(again.nodes.size).toBe(saved.nodes.size)
})

test('a component made of a detached layer does not lend its id to its instances', async () => {
  const { graph, page, card } = cardWithTag()
  const inner = graph.createNode('FRAME', card.id, { name: 'Inner' })
  graph.createNode('RECTANGLE', inner.id, { name: 'Back' })
  const instance = expectDefined(graph.createInstance(card.id, page, { y: 400 }))
  const opened = await reopen(graph)
  opened.detachInstance(instance.id)
  const copy = expectDefined(opened.getChildren(instance.id).find((node) => node.name === 'Inner'))
  opened.reparentNode(copy.id, page)
  opened.updateNode(copy.id, { type: 'COMPONENT' })
  const use = expectDefined(opened.createInstance(copy.id, page, { y: 800 }))

  const saved = await reopen(opened)
  expect(saved.getNode(copy.id)?.type).toBe('COMPONENT')
  expect(saved.getNode(use.id)?.componentId).toBe(copy.id)
})
