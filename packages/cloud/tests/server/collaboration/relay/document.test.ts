import { describe, expect, test } from 'bun:test'

import { decodeRoomUpdate } from '#cloud/contract'
import { openRoomDocument, type RoomDocument } from '#cloud/server/collaboration/relay/document'
import * as Y from 'yjs'

/** What a peer holding `stateVector` of `copy` has after the room's reply. */
function answer(document: RoomDocument, copy = new Y.Doc()): Y.Doc {
  const reply = decodeRoomUpdate(document.reply(Y.encodeStateVector(copy)), {
    limit: 1 << 24,
    compressed: true
  })
  if (reply) Y.applyUpdateV2(copy, reply)
  return copy
}

/** The updates `editor` makes as `edit` runs. */
function made(editor: Y.Doc, edit: () => void): Uint8Array[] {
  const updates: Uint8Array[] = []
  const listen = (update: Uint8Array) => updates.push(update)
  editor.on('update', listen)
  edit()
  editor.off('update', listen)
  return updates
}

/** The one update `editor` makes as `edit` runs. */
function madeOnce(editor: Y.Doc, edit: () => void): Uint8Array {
  const [update] = made(editor, edit)
  if (!update) throw new Error('The edit changed nothing')
  return update
}

/** Repeatable pseudo-random numbers below `limit`. */
function randomFrom(seed: number) {
  let state = seed
  return (limit: number) => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648
    return state % limit
  }
}

const contents = (doc: Y.Doc) => ({
  layers: doc.getMap('layers').toJSON(),
  lines: doc.getArray('lines').toJSON()
})

describe('room document', () => {
  test.each([1, 2, 3, 4, 5, 6])('keeps what a built document would (seed %i)', (seed) => {
    const random = randomFrom(seed)
    const editors = [new Y.Doc(), new Y.Doc(), new Y.Doc()]
    const anyEditor = () => editors[random(editors.length)] ?? new Y.Doc()
    const built = new Y.Doc()
    let document = openRoomDocument(null, [])
    let logged: Uint8Array[] = []
    let snapshot: Uint8Array | null = null
    const log = (update: Uint8Array) => logged.push(update)
    document.onUpdate(log)
    for (let step = 0; step < 300; step++) {
      const editor = anyEditor()
      const updates = made(editor, () => {
        const layers = editor.getMap('layers')
        const lines = editor.getArray('lines')
        const id = `l${random(12)}`
        const layer = layers.get(id)
        const kind = random(6)
        if (kind === 0) layers.delete(id)
        else if (kind === 1) lines.insert(random(lines.length + 1), [step, `line ${step}`])
        else if (kind === 2 && lines.length > 0) lines.delete(random(lines.length), 1)
        else if (layer instanceof Y.Map) layer.set(`f${random(5)}`, { step })
        else layers.set(id, new Y.Map([['name', `layer ${step}`]]))
      })
      for (const update of updates) {
        document.apply(update)
        Y.applyUpdate(built, update)
      }
      expect(document.stateVector()).toEqual(Y.encodeStateVector(built))
      // An editor syncs: all it has, much of it known, and what the room has for it.
      if (random(8) === 0) {
        const other = anyEditor()
        const all = Y.encodeStateAsUpdate(other)
        document.apply(all)
        Y.applyUpdate(built, all)
        // Sent again, it is nothing new.
        expect(document.apply(all)).toBe(false)
        answer(document, other)
        expect(contents(other)).toEqual(contents(built))
      }
      // The object is set aside, and loads the room from what was saved.
      if (random(20) === 0) {
        if (random(2) === 0) {
          snapshot = document.fold()
          logged = []
        }
        document = openRoomDocument(snapshot, logged)
        document.onUpdate(log)
      }
    }
    expect(contents(answer(document))).toEqual(contents(built))
  })

  test('holds an update that comes before the one it follows', () => {
    const editor = new Y.Doc()
    const first = madeOnce(editor, () => editor.getText('t').insert(0, 'a'))
    const second = madeOnce(editor, () => editor.getText('t').insert(1, 'b'))
    const third = madeOnce(editor, () => editor.getText('t').insert(2, 'c'))
    const document = openRoomDocument(null, [])
    document.apply(first)
    document.apply(third)
    // The room still asks for what it lacks.
    expect(Y.decodeStateVector(document.stateVector()).get(editor.clientID)).toBe(1)
    document.apply(second)
    expect(document.stateVector()).toEqual(Y.encodeStateVector(editor))
    expect(answer(document).getText('t').toString()).toBe('abc')
  })

  test('drops what was deleted as it folds', () => {
    const editor = new Y.Doc()
    const document = openRoomDocument(null, [])
    const text = editor.getText('t')
    for (const update of made(editor, () => text.insert(0, 'x'.repeat(50_000))))
      document.apply(update)
    for (const update of made(editor, () => text.delete(0, 50_000))) document.apply(update)
    expect(document.bytes).toBeGreaterThan(50_000)
    expect(document.fold().byteLength).toBeLessThan(100)
    expect(document.bytes).toBeLessThan(100)
  })

  test('refuses a malformed update and stays as it was', () => {
    const editor = new Y.Doc()
    editor.getText('t').insert(0, 'kept')
    const document = openRoomDocument(Y.encodeStateAsUpdate(editor), [])
    expect(() => document.apply(new Uint8Array([9, 9, 9, 9]))).toThrow()
    expect(answer(document).getText('t').toString()).toBe('kept')
  })
})
