import { describe, expect, test } from 'bun:test'

import * as Y from 'yjs'

import type { TranscriptLine } from '@open-pencil/threads/protocol'

import { packLines } from '@/app/threads/live/moved'
import { threadsRoom } from '@/app/threads/live/room'

const THREAD = 't_0123456789abcdef'
const HASH = 'a'.repeat(64)
const RUN = 'r_01234567'

const line = (uuid: string, fields: Partial<TranscriptLine> = {}): TranscriptLine => ({
  uuid,
  cli: 'claude',
  type: 'assistant',
  ts: '2026-12-28T00:00:00.000Z',
  raw: '{"type":"assistant"}',
  ...fields
})

/** A thread whose first three lines are kept outside its room, with one more in it. */
async function roomWithMoved(readable = true) {
  const doc = new Y.Doc()
  const bytes = packLines([line('a'), line('b', { runId: RUN }), line('c', { runId: RUN })])
  let reads = 0
  const room = threadsRoom('d_moved', doc, Promise.resolve(), async () => {
    reads++
    return readable ? { bytes } : null
  })
  await room.ready
  doc.getArray(`threadLines:${THREAD}`).push([{ moved: HASH, count: 3 }, line('d')])
  return { room, doc, reads: () => reads }
}
const ids = (lines: TranscriptLine[]) => lines.map(({ uuid }) => uuid).join('')

describe('lines kept outside the threads room', () => {
  test('are in the transcript in their place once read, and observers hear of it', async () => {
    const { room, reads } = await roomWithMoved()
    const { promise, resolve } = Promise.withResolvers<undefined>()
    const stop = room.observe(() => resolve(undefined))
    expect(ids(room.lines(THREAD))).toBe('d')
    expect(room.unreadLines(THREAD)).toBe(3)
    await promise
    expect(ids(room.lines(THREAD))).toBe('abcd')
    expect(room.unreadLines(THREAD)).toBe(0)
    await room.linesReady(THREAD)
    expect(reads()).toBe(1)
    stop()
  })

  test('that cannot be read are never taken for the whole conversation', async () => {
    const { room } = await roomWithMoved(false)
    await expect(room.linesReady(THREAD)).rejects.toThrow('cannot be read')
    expect(room.unreadLines(THREAD)).toBe(3)
  })

  test('are not added twice, and stand where they stood when lines after them are cut', async () => {
    const { room, doc } = await roomWithMoved()
    await room.linesReady(THREAD)
    room.appendLines(THREAD, [line('b'), line('e')])
    expect(ids(room.lines(THREAD))).toBe('abcde')
    room.truncateLines(THREAD, 'd')
    expect(ids(room.lines(THREAD))).toBe('abc')
    expect(doc.getArray(`threadLines:${THREAD}`).length).toBe(1)
  })

  test('can be cut in the middle, and stay taken back', async () => {
    const { room, doc } = await roomWithMoved()
    await room.linesReady(THREAD)
    room.truncateLines(THREAD, 'b')
    expect(ids(room.lines(THREAD))).toBe('a')
    expect(room.removedLines().toSorted()).toEqual(['b', 'c', 'd'])
    // Another machine moved the same lines meanwhile.
    doc.getArray(`threadLines:${THREAD}`).push([{ moved: HASH, count: 3 }])
    expect(ids(room.lines(THREAD))).toBe('a')
  })

  test('go with a run that lost its lock', async () => {
    const { room } = await roomWithMoved()
    await room.linesReady(THREAD)
    room.yieldRun(THREAD, RUN, 'a')
    expect(ids(room.lines(THREAD))).toBe('ad')
  })
})
