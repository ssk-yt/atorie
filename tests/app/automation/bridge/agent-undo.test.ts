import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'

import { SceneGraph } from '@open-pencil/scene-graph'

import { endAgentSession } from '@/app/automation/agents'
import { makeFigmaFromStore } from '@/app/automation/bridge/figma-factory'
import { createAutomationCommandHandlers } from '@/app/automation/bridge/handlers'
import type { AutomationTarget } from '@/app/automation/bridge/target'
import { createEditorStore, type EditorStore } from '@/app/editor/session/create'

const { handleTargetCommand } = createAutomationCommandHandlers(makeFigmaFromStore)
const ALICE = { session: 'session-a', kind: 'mcp' }
const BOB = { session: 'session-b', kind: 'mcp' }
const THREAD = { session: 'session-c', kind: 'mcp', chat: '0123456789abcdef' }
let stores: EditorStore[] = []

beforeEach(() => {
  // The automation FigmaAPI reads the viewport size from the window.
  Object.assign(globalThis, { window: { innerWidth: 1024, innerHeight: 768 } })
})

afterEach(() => {
  for (const store of stores) store.dispose()
  stores = []
  for (const session of ['session-a', 'session-b', 'session-c', 'session-d'])
    endAgentSession(session)
  Reflect.deleteProperty(globalThis, 'window')
})

function document(): { store: EditorStore; target: AutomationTarget; node: string } {
  const store = createEditorStore(new SceneGraph())
  stores.push(store)
  const pageId = store.state.currentPageId
  const node = store.createShape('RECTANGLE', 0, 0, 100, 100)
  return {
    store,
    node,
    target: { store, documentId: 'tab-1', documentName: 'Document', pageId, pageName: 'Page 1' }
  }
}

function setOpacity(target: AutomationTarget, node: string, opacity: number, agent: object) {
  return handleTargetCommand(target, 'tool', {
    name: 'update_node',
    args: { id: node, opacity },
    agent
  })
}

describe('undo and redo of one agent among several (03 §1.4)', () => {
  test('an agent steps back through its own changes, never another agent’s', async () => {
    const { store, target, node } = document()
    await setOpacity(target, node, 0.5, ALICE)
    await setOpacity(target, node, 0.25, BOB)

    expect(handleTargetCommand(target, 'undo', { agent: ALICE })).rejects.toThrow(
      'was made by another agent'
    )
    expect(store.graph.getNode(node)?.opacity).toBe(0.25)

    const undone = await handleTargetCommand(target, 'undo', { agent: BOB })
    expect(undone).toMatchObject({ result: { applied: true, label: 'Agent: update_node' } })
    expect(store.graph.getNode(node)?.opacity).toBe(0.5)
    expect(handleTargetCommand(target, 'redo', { agent: ALICE })).rejects.toThrow(
      'was made by another agent'
    )
    await handleTargetCommand(target, 'redo', { agent: BOB })
    expect(store.graph.getNode(node)?.opacity).toBe(0.25)
  })

  test('a thread’s steps stay its own when its CLI comes back under a new session', async () => {
    const { store, target, node } = document()
    await setOpacity(target, node, 0.5, THREAD)
    await handleTargetCommand(target, 'undo', { agent: { ...THREAD, session: 'session-d' } })
    expect(store.graph.getNode(node)?.opacity).toBe(1)
  })

  test('a person’s undo passes over an agent’s steps, which the agent takes back itself (02 §2.8)', async () => {
    const { store, target, node } = document()
    store.updateNodeWithUndo(node, { name: 'Mine' }, 'Rename')
    await setOpacity(target, node, 0.5, THREAD)

    store.undoAction()
    expect(store.graph.getNode(node)).toMatchObject({ name: 'Rectangle 1', opacity: 0.5 })
    await handleTargetCommand(target, 'undo', { agent: THREAD })
    expect(store.graph.getNode(node)).toMatchObject({ name: 'Rectangle 1', opacity: 1 })
    // Redo, too, is the person's own: the agent's undone step stays undone.
    store.redoAction()
    expect(store.graph.getNode(node)).toMatchObject({ name: 'Mine', opacity: 1 })
  })

  test('a person’s change is not an agent’s to undo', async () => {
    const { store, target, node } = document()
    await setOpacity(target, node, 0.5, ALICE)
    store.updateNodeWithUndo(node, { opacity: 0.3 }, 'Set opacity')
    expect(handleTargetCommand(target, 'undo', { agent: ALICE })).rejects.toThrow(
      'was made in the editor'
    )
  })
})
