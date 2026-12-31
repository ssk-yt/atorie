import 'fake-indexeddb/auto'
import { describe, expect, test } from 'bun:test'

import { islesOf } from '@open-pencil/core'

import { createTab } from '@/app/tabs'

import { request, useAutomationHandlerGlobals } from '#tests/helpers/automation/handlers'

useAutomationHandlerGlobals()

function setup() {
  const { id, store } = createTab()
  const pageId = store.state.currentPageId
  const card = store.graph.createNode('FRAME', pageId, { name: 'Card', width: 200, height: 200 })
  const call = (name: string, args: Record<string, unknown> = {}) =>
    request('tool', { document_id: id, name, args })
  const isles = () => islesOf(store.graph, pageId)
  return { call, card, isles, pageId, store }
}

describe('an agent sorting a page into islands', () => {
  test('is undone in one step', async () => {
    const { call, card, isles, pageId, store } = setup()
    await call('edit_islands', {
      operations: [
        { op: 'create', name: 'One', layer_ids: [card.id] },
        { op: 'create', name: 'Two' },
        { op: 'link', from: 'Two', to: 'One' }
      ]
    })
    expect(isles().map(({ name }) => name)).toEqual(['One', 'Two'])

    store.undo.undo()
    expect(isles()).toEqual([])
    expect(store.graph.getNode(card.id)).toMatchObject({ parentId: pageId, x: 0, y: 0 })
  })

  test('changes nothing when one operation fails', async () => {
    const { call, card, isles, pageId, store } = setup()
    const answer = await call('edit_islands', {
      operations: [
        { op: 'create', name: 'One', layer_ids: [card.id] },
        { op: 'link', from: 'One', to: 'Gone' }
      ]
    }).catch((error: unknown) => error)

    expect(answer instanceof Error ? answer.message : JSON.stringify(answer)).toContain(
      'Operation 2 (link)'
    )
    expect(isles()).toEqual([])
    expect(store.graph.getNode(card.id)?.parentId).toBe(pageId)
    expect(store.undo.canUndo).toBe(false)
  })

  test('is told which one the person has open', async () => {
    const { call, card, isles, store } = setup()
    await call('edit_islands', {
      operations: [{ op: 'create', name: 'One', layer_ids: [card.id] }]
    })
    store.state.isles = true
    store.state.isleId = isles()[0].id

    expect(await call('list_islands')).toMatchObject({ result: { open: isles()[0].id } })
  })
})
