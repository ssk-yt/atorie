import { describe, expect, test } from 'bun:test'

import {
  combineRunChanges,
  createEditor,
  emptyRunChanges,
  revertRunChanges,
  runChangeCount,
  runChangesOf,
  settleRunChanges,
  type DocumentChange,
  type RunChanges
} from '@open-pencil/core'

function setup() {
  const editor = createEditor()
  const pageId = editor.state.currentPageId
  const card = editor.graph.createNode('FRAME', pageId, { name: 'Card', x: 0, width: 200 })
  const title = editor.graph.createNode('RECTANGLE', card.id, { name: 'Title', opacity: 1 })
  const button = editor.graph.createNode('RECTANGLE', card.id, { name: 'Button', opacity: 1 })
  return { editor, pageId, card, title, button }
}

type Editor = ReturnType<typeof setup>['editor']

/** Runs `edits` as a run of agent steps, one recorded edit each, and returns the run's change. */
function run(editor: Editor, ...edits: (() => void)[]): RunChanges {
  let changes = emptyRunChanges()
  for (const edit of edits) {
    let recorded: DocumentChange | undefined
    editor.recordEdit({ label: 'Agent: step', onRecorded: (change) => (recorded = change) }, edit)
    if (recorded) changes = combineRunChanges(changes, runChangesOf(recorded))
  }
  return settleRunChanges(editor.graph, changes)
}

/** A person's edit after the run. */
function edit(editor: Editor, change: () => void) {
  editor.recordEdit({ label: 'Edit' }, change)
}

describe('run changes', () => {
  test('keep each field as the run found it and as it left it, across its steps', () => {
    const { editor, title } = setup()
    const changes = run(
      editor,
      () => editor.graph.updateNode(title.id, { opacity: 0.5 }),
      () => editor.graph.updateNode(title.id, { opacity: 0.2, name: 'Heading' })
    )

    expect(changes.layers[title.id]).toEqual({
      before: { kind: 'fields', fields: { opacity: 1, name: 'Title' } },
      after: { kind: 'fields', fields: { opacity: 0.2, name: 'Heading' } }
    })
    expect(changes.stepCount).toBe(2)
    expect(runChangeCount(changes)).toBe(1)
  })

  test('leave out a layer the run made and removed, and a field it changed back', () => {
    const { editor, pageId, title } = setup()
    let made = ''
    const changes = run(
      editor,
      () => (made = editor.graph.createNode('ELLIPSE', pageId).id),
      () => editor.graph.updateNode(title.id, { opacity: 0.5 }),
      () => editor.graph.deleteNode(made),
      () => editor.graph.updateNode(title.id, { opacity: 1 })
    )

    expect(changes.layers).toEqual({})
    expect(changes.children).toEqual({})
  })
})

describe('taking a run back', () => {
  test('puts back the fields it changed', () => {
    const { editor, title } = setup()
    const changes = run(editor, () => editor.graph.updateNode(title.id, { opacity: 0.4 }))

    const result = editor.recordEdit({ label: 'Revert' }, () =>
      revertRunChanges(editor.graph, changes)
    )

    expect(result).toEqual({ applied: 1, conflicts: [] })
    expect(editor.graph.getNode(title.id)?.opacity).toBe(1)
    // One undo step brings the run's edit back.
    editor.undo.undo()
    expect(editor.graph.getNode(title.id)?.opacity).toBe(0.4)
  })

  test('deletes the layers it created, keeping what someone else put in them', () => {
    const { editor, pageId } = setup()
    let frame = ''
    const changes = run(editor, () => {
      frame = editor.graph.createNode('FRAME', pageId, { name: 'New' }).id
      editor.graph.createNode('TEXT', frame, { name: 'Label' })
    })
    let theirs = ''
    edit(editor, () => (theirs = editor.graph.createNode('ELLIPSE', frame, { name: 'Dot' }).id))

    revertRunChanges(editor.graph, changes)

    expect(editor.graph.getNode(frame)).toBeUndefined()
    expect(editor.graph.getNode(theirs)?.parentId).toBe(pageId)
  })

  test('makes the layers it deleted again, in their place', () => {
    const { editor, card, title, button } = setup()
    const changes = run(editor, () => editor.graph.deleteNode(title.id))

    revertRunChanges(editor.graph, changes)

    expect(editor.graph.getNode(title.id)).toMatchObject({ name: 'Title', parentId: card.id })
    expect(editor.graph.getNode(card.id)?.childIds).toEqual([title.id, button.id])
  })

  test('puts a reordered child list back', () => {
    const { editor, card, title, button } = setup()
    const changes = run(editor, () => editor.graph.insertChildAt(button.id, card.id, 0))

    revertRunChanges(editor.graph, changes)

    expect(editor.graph.getNode(card.id)?.childIds).toEqual([title.id, button.id])
  })

  test('leaves what someone changed since, and says so', () => {
    const { editor, title, button } = setup()
    const changes = run(editor, () => {
      editor.graph.updateNode(title.id, { opacity: 0.4 })
      editor.graph.updateNode(button.id, { opacity: 0.6 })
    })
    edit(editor, () => editor.graph.updateNode(title.id, { opacity: 0.8 }))

    const preview = revertRunChanges(editor.graph, changes, { dryRun: true })
    expect(preview.conflicts).toEqual([
      { nodeId: title.id, nodeName: 'Title', field: 'opacity', current: 0.8, restoreTo: 1 }
    ])
    expect(editor.graph.getNode(button.id)?.opacity).toBe(0.6)

    revertRunChanges(editor.graph, changes)
    expect(editor.graph.getNode(title.id)?.opacity).toBe(0.8)
    expect(editor.graph.getNode(button.id)?.opacity).toBe(1)
  })

  test('overwrites what someone changed since when forced', () => {
    const { editor, title } = setup()
    const changes = run(editor, () => editor.graph.updateNode(title.id, { opacity: 0.4 }))
    edit(editor, () => editor.graph.updateNode(title.id, { opacity: 0.8 }))

    const result = revertRunChanges(editor.graph, changes, { force: true })

    expect(result.conflicts).toHaveLength(1)
    expect(editor.graph.getNode(title.id)?.opacity).toBe(1)
  })

  test('keeps a layer it created that someone changed since, unless forced', () => {
    const { editor, pageId } = setup()
    let made = ''
    const changes = run(editor, () => (made = editor.graph.createNode('ELLIPSE', pageId).id))
    edit(editor, () => editor.graph.updateNode(made, { name: 'Kept' }))

    expect(revertRunChanges(editor.graph, changes).conflicts[0]).toMatchObject({
      nodeId: made,
      field: 'name',
      current: 'Kept',
      restoreTo: null
    })
    expect(editor.graph.getNode(made)).toBeDefined()

    revertRunChanges(editor.graph, changes, { force: true })
    expect(editor.graph.getNode(made)).toBeUndefined()
  })

  test('reports a layer someone deleted since as a conflict', () => {
    const { editor, title } = setup()
    const changes = run(editor, () => editor.graph.updateNode(title.id, { opacity: 0.4 }))
    edit(editor, () => editor.graph.deleteNode(title.id))

    const result = revertRunChanges(editor.graph, changes, { force: true })

    expect(result.conflicts).toEqual([
      { nodeId: title.id, nodeName: title.id, field: 'layer', current: null, restoreTo: null }
    ])
    expect(editor.graph.getNode(title.id)).toBeUndefined()
  })

  test('does not count a layer someone added beside its own as a reorder', () => {
    const { editor, card, title, button } = setup()
    let made = ''
    const changes = run(editor, () => (made = editor.graph.createNode('ELLIPSE', card.id).id))
    let theirs = ''
    edit(editor, () => (theirs = editor.graph.createNode('ELLIPSE', card.id).id))

    const result = revertRunChanges(editor.graph, changes)

    expect(result.conflicts).toEqual([])
    expect(editor.graph.getNode(made)).toBeUndefined()
    expect(editor.graph.getNode(card.id)?.childIds).toEqual([title.id, button.id, theirs])
  })
})
