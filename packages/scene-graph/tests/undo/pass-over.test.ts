import { expect, test } from 'bun:test'

import { UndoManager, type UndoEntry } from '@open-pencil/scene-graph/undo'

/** A step that logs when it is undone and redone, and whether someone else made it. */
function steps() {
  const log: string[] = []
  const others = new Set<UndoEntry>()
  const step = (label: string, other = false): UndoEntry => {
    const entry = {
      label,
      forward: () => log.push(`redo ${label}`),
      inverse: () => log.push(`undo ${label}`)
    }
    if (other) others.add(entry)
    return entry
  }
  return { log, step, isOther: (entry: UndoEntry) => others.has(entry) }
}

test('undo and redo pass over the steps they are told to, newest of the rest first', () => {
  const { log, step, isOther } = steps()
  const undo = new UndoManager()
  undo.setPassOver(isOther)
  undo.push(step('mine 1'))
  undo.push(step('agent 1', true))
  undo.push(step('mine 2'))
  undo.push(step('agent 2', true))

  expect(undo.undo()).toBe('mine 2')
  expect(undo.undo()).toBe('mine 1')
  expect(undo.undo()).toBeNull()
  expect(log).toEqual(['undo mine 2', 'undo mine 1'])
  // The agents' steps stay applied, in their order.
  expect(undo.peekUndo()?.label).toBe('agent 2')
  expect(undo.peekUndo(1)?.label).toBe('agent 1')

  expect(undo.redo()).toBe('mine 1')
  expect(undo.redo()).toBe('mine 2')
  expect(log.slice(2)).toEqual(['redo mine 1', 'redo mine 2'])
})

test('an exact undo takes the newest step whoever made it', () => {
  const { log, step, isOther } = steps()
  const undo = new UndoManager()
  undo.setPassOver(isOther)
  undo.push(step('mine'))
  undo.push(step('agent', true))

  expect(undo.undo({ exact: true })).toBe('agent')
  expect(undo.redo({ exact: true })).toBe('agent')
  expect(log).toEqual(['undo agent', 'redo agent'])
  expect(undo.stateOf(undo.peekUndo(1) ?? step('none'))).toBe('applied')
})

test('without a pass-over rule every step is taken in order', () => {
  const { step } = steps()
  const undo = new UndoManager()
  undo.push(step('first'))
  undo.push(step('second', true))
  expect(undo.undo()).toBe('second')
  expect(undo.undo()).toBe('first')
})
