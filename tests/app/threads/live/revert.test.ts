import { describe, expect, test } from 'bun:test'

import * as Y from 'yjs'

import type { TranscriptLine } from '@open-pencil/threads/protocol'

import { lastExchange } from '@/app/threads/live/revert'
import { threadsRoom } from '@/app/threads/live/room'

const THREAD = 't_0123456789abcdef'

function line(uuid: string, fields: Partial<TranscriptLine>): TranscriptLine {
  return {
    uuid,
    cli: 'claude',
    type: 'assistant',
    ts: '2026-11-23T00:00:00.000Z',
    raw: '{}',
    ...fields
  }
}

const notice = (uuid: string, runId: string) =>
  line(uuid, {
    type: 'system',
    runId,
    notice: { kind: 'modelFallback', from: 'opus', to: 'sonnet' }
  })

describe('the last exchange of a thread (04 §4.4)', () => {
  test('starts at a notice its run wrote just before the message, so undoing takes it too', () => {
    const room = threadsRoom('doc', new Y.Doc(), Promise.resolve())
    room.appendLines(THREAD, [
      notice('n0', 'r_00000000'),
      line('m0', { type: 'user', author: 'sskyt', runId: 'r_00000000' }),
      line('a0', { runId: 'r_00000000' }),
      notice('n1', 'r_00000001'),
      line('m1', { type: 'user', author: 'sskyt', runId: 'r_00000001' }),
      line('a1', { runId: 'r_00000001' })
    ])
    const exchange = lastExchange(room, THREAD, 'sskyt')
    expect(exchange?.message.uuid).toBe('m1')
    // The earlier exchange's notice stays with the earlier exchange.
    expect(exchange?.from).toBe('n1')
  })

  test('starts at the message when no notice comes before it', () => {
    const room = threadsRoom('doc', new Y.Doc(), Promise.resolve())
    room.appendLines(THREAD, [
      notice('n0', 'r_00000000'),
      line('m0', { type: 'user', author: 'sskyt', runId: 'r_00000000' }),
      line('a0', { runId: 'r_00000000' }),
      line('m1', { type: 'user', author: 'sskyt', runId: 'r_00000001' }),
      line('a1', { runId: 'r_00000001' })
    ])
    expect(lastExchange(room, THREAD, 'sskyt')?.from).toBe('m1')
  })
})
