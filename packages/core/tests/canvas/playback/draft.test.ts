import { describe, expect, test } from 'bun:test'

import { SceneGraph } from '@open-pencil/scene-graph'
import { expectDefined } from '@open-pencil/test-support/assert'

import {
  createHand,
  draftChange,
  draftOf,
  giveEdit,
  handValues,
  moveHand,
  pairDrafted,
  planEditPlayback,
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

    const count = graph.nodes.size
    const playback = withPlayedValues(graph, next.moved, next.layers, () =>
      expectDefined(
        planEditPlayback(graph, change, { pageId: page(graph), view, settles: true }),
        'playback'
      )
    )
    // The card makes room by itself; the hand only writes.
    expect(playback.settling.map(({ nodeId }) => nodeId)).toEqual(['c/0'])
    expect(playback.acts.map(({ nodeId, gestures }) => [nodeId, gestures])).toEqual([
      ['c/0/0', ['type']],
      ['c/0/1', ['type']]
    ])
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

  test('the edit goes on from the draft: what it had is not made again', () => {
    const graph = new SceneGraph()
    const draft = draftOf(graph, stagedCard(graph, ['Title', 'Bo']), 'c')
    const finish = captureDocumentChange(graph, page(graph))
    const made = card(graph, page(graph), ['Title', 'Body', 'More'])
    const change = finish()
    const { before, now } = pairDrafted(graph, change, draft)
    const playback = expectDefined(
      planEditPlayback(graph, change, {
        pageId: page(graph),
        view,
        drafted: before,
        settles: true
      }),
      'playback'
    )
    const [title, body, more] = expectDefined(graph.getNode(made), 'card').childIds
    expect(now.get('c/0/0')).toBe(title)
    expect(playback.settling.map(({ nodeId }) => nodeId)).toEqual([made])
    expect(playback.acts.map(({ nodeId, from, isNew }) => [nodeId, from, isNew])).toEqual([
      [body, { text: 'Bo' }, false],
      [more, { text: '' }, true]
    ])
  })

  test('a text still being typed goes on with what is written after it', () => {
    const graph = new SceneGraph()
    const pageId = page(graph)
    const text = graph.createNode('TEXT', pageId, { text: 'Sign', width: 100, height: 20 })
    const change = (edit: () => void) => {
      const finish = captureDocumentChange(graph, pageId)
      edit()
      return expectDefined(
        planEditPlayback(graph, finish(), { pageId, view, settles: true }),
        'playback'
      )
    }
    const hand = createHand()
    const stage = { graph, scale: 1 }
    const shown = () => handValues(stage, hand)
    giveEdit(
      [hand],
      hand,
      change(() => graph.updateNode(text.id, { text: 'Sign in' })),
      shown()
    )
    const seen = new Set<string>()
    const pass = (count: number) => {
      for (let frame = 0; frame < count; frame++) {
        moveHand(stage, hand, 10)
        seen.add(shown().get(text.id)?.text ?? text.text)
      }
    }
    pass(8)
    giveEdit(
      [hand],
      hand,
      change(() => graph.updateNode(text.id, { text: 'Sign in now' })),
      shown()
    )
    expect(hand.acts).toHaveLength(1)
    pass(200)
    const lengths = [...seen].map(({ length }) => length)
    expect(lengths).toEqual(lengths.toSorted((a, b) => a - b))
    expect([...seen].at(-1)).toBe('Sign in now')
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
    expect(playback.acts[0]).toMatchObject({ nodeId: box.id, from: { x: -290, y: -90 } })
  })
})
