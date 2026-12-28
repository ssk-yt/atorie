import { describe, expect, test } from 'bun:test'

import { SceneGraph } from '@open-pencil/scene-graph'
import { expectDefined } from '@open-pencil/test-support/assert'

import {
  draftChange,
  draftOf,
  hurryDraft,
  newestDrafted,
  pairDrafted,
  planEditPlayback,
  playedValues,
  withPlayedValues
} from '#core/canvas/playback'
import { captureDocumentChange } from '#core/editor/history/document-change'

const view = { x: 0, y: 0, width: 1000, height: 1000 }
const page = (graph: SceneGraph) => expectDefined(graph.getPages()[0], 'page').id

/** A card with `texts`, on the page of a graph of its own, as staging makes it. */
function stagedCard(graph: SceneGraph, texts: string[]) {
  const staged = new SceneGraph()
  const root = expectDefined(graph.getNode(page(graph)), 'page')
  staged.nodes.set(root.id, { ...root, childIds: [] })
  return { graph: staged, renderedIds: [card(staged, root.id, texts)] }
}

function card(graph: SceneGraph, pageId: string, texts: string[]): string {
  const frame = graph.createNode('FRAME', pageId, { width: 200, height: texts.length * 40 })
  for (const [index, text] of texts.entries())
    graph.createNode('TEXT', frame.id, { text, y: index * 40, width: 100, height: 20 })
  return frame.id
}

describe('drafts of layers still being written', () => {
  test('a draft keeps its ids as it grows, and only what is new to it is added', () => {
    const graph = new SceneGraph()
    const first = draftOf(graph, stagedCard(graph, ['Ti']), 'c')
    const next = draftOf(graph, stagedCard(graph, ['Title', 'Body']), 'c')
    const change = draftChange(graph, page(graph), next, first)
    expect(change.created.map(({ id }) => id)).toEqual(['c/0/1'])
    expect(change.updated.map(({ id }) => id)).toEqual(['c/0', 'c/0/0'])
    expect(newestDrafted(next)?.id).toBe('c/0/1')

    const count = graph.nodes.size
    const playback = withPlayedValues(graph, next.moved, next.layers, () =>
      expectDefined(planEditPlayback(graph, change, { pageId: page(graph), view }), 'playback')
    )
    expect(playback.tracks.map(({ nodeId, kind }) => [nodeId, kind])).toEqual([
      ['c/0', 'change'],
      ['c/0/0', 'type'],
      ['c/0/1', 'type']
    ])
    expect(hurryDraft(playback).total).toBeLessThan(500)
    expect(graph.nodes.size).toBe(count)
  })

  test('layers that make room show where they go, and the document keeps them where they are', () => {
    const graph = new SceneGraph()
    const list = graph.createNode('FRAME', page(graph), { width: 200, height: 200 })
    const below = graph.createNode('RECTANGLE', list.id, { y: 0, width: 200, height: 40 })
    const staged = new SceneGraph()
    for (const node of [list, below]) staged.nodes.set(node.id, structuredClone(node))
    const added = staged.createNode('RECTANGLE', list.id, { width: 200, height: 40 })
    staged.insertChildAt(added.id, list.id, 0)
    staged.updateNode(below.id, { y: 40 })
    const draft = draftOf(graph, { graph: staged, renderedIds: [added.id] }, 'c')
    expect(draft.moved).toEqual(new Map([[below.id, { y: 40 }]]))
    withPlayedValues(graph, draft.moved, draft.layers, () => {
      expect(graph.getNode(list.id)?.childIds).toEqual(['c/0', below.id])
    })
    expect(below.y).toBe(0)
    expect(list.childIds).toEqual([below.id])
  })

  test('the edit goes on from the draft: what it showed does not play again', () => {
    const graph = new SceneGraph()
    const draft = draftOf(graph, stagedCard(graph, ['Title', 'Bo']), 'c')
    const finish = captureDocumentChange(graph, page(graph))
    const made = card(graph, page(graph), ['Title', 'Body', 'More'])
    const change = finish()
    const drafted = pairDrafted(graph, change, draft, new Map([['c/0/1', { text: 'B' }]]))
    const playback = expectDefined(
      planEditPlayback(graph, change, { pageId: page(graph), view, drafted }),
      'playback'
    )
    const [title, body, more] = expectDefined(graph.getNode(made), 'card').childIds
    expect(playback.tracks.map(({ nodeId, kind, isNew }) => [nodeId, kind, isNew])).toEqual([
      [made, 'change', false],
      [body, 'type', false],
      [more, 'type', true]
    ])
    const start = playedValues(graph, playback, 0)
    expect(start.get(title ?? '')).toBeUndefined()
    expect(start.get(body ?? '')?.text).toBe('B')
  })

  test('a layer moved to another parent sets out from where it was on the page', () => {
    const graph = new SceneGraph()
    const pageId = page(graph)
    const box = graph.createNode('RECTANGLE', pageId, { x: 10, y: 10, width: 50, height: 50 })
    const frame = graph.createNode('FRAME', pageId, { x: 300, y: 100, width: 200, height: 200 })
    const finish = captureDocumentChange(graph, pageId)
    graph.insertChildAt(box.id, frame.id, 0)
    graph.updateNode(box.id, { x: 20, y: 20 })
    const playback = expectDefined(planEditPlayback(graph, finish(), { pageId, view }), 'playback')
    expect(playedValues(graph, playback, 0).get(box.id)).toEqual({ x: -290, y: -90 })
  })
})
