import { describe, expect, test } from 'bun:test'

import * as Y from 'yjs'

import { threadsRoom } from '@/app/threads/live/room'

describe('the bundled agents of a shared document (07 §10 7-7)', () => {
  test('two machines that each add them before syncing end up with one of each', async () => {
    const first = threadsRoom('doc', new Y.Doc(), Promise.resolve())
    const second = threadsRoom('doc', new Y.Doc(), Promise.resolve())
    await Promise.all([first.ready, second.ready])

    Y.applyUpdate(first.doc, Y.encodeStateAsUpdate(second.doc))
    Y.applyUpdate(second.doc, Y.encodeStateAsUpdate(first.doc))

    const names = first.agents().map((agent) => agent.name)
    expect(names.length).toBeGreaterThan(0)
    expect(new Set(names).size).toBe(names.length)
    expect(
      second
        .agents()
        .map((agent) => agent.id)
        .toSorted()
    ).toEqual(
      first
        .agents()
        .map((agent) => agent.id)
        .toSorted()
    )
  })
})
