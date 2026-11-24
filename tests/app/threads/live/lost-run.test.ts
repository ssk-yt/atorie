import { describe, expect, test } from 'bun:test'

import * as Y from 'yjs'

import { RPC_ERROR, type TranscriptLine } from '@open-pencil/threads/protocol'

import { displayLines } from '@/app/threads/live/display'
import { threadsRoom } from '@/app/threads/live/room'
import { awaitStep, forgetStep, requireInStep } from '@/app/threads/live/step'

const THREAD = 't_0123456789abcdef'
const TAKER = 'r_00000001'
const LOST = 'r_00000002'

function line(uuid: string, fields: Partial<TranscriptLine>): TranscriptLine {
  return {
    uuid,
    cli: 'claude',
    type: 'assistant',
    ts: '2026-11-23T00:00:00.000Z',
    raw: '{"type":"assistant","message":{"content":[{"type":"text","text":"hi"}]}}',
    ...fields
  }
}

const message = (uuid: string, runId: string, text: string) =>
  line(uuid, { type: 'user', author: 'sskyt', runId, attachments: { text } })

describe('a run that lost its lock (03 §2.7)', () => {
  test('leaves what the taker had, drops what it wrote after, and keeps its message', () => {
    const room = threadsRoom('doc', new Y.Doc(), Promise.resolve())
    room.appendLines(THREAD, [
      message('m1', LOST, 'count to 3000'),
      line('a1', { runId: LOST }),
      // The taker had these; what follows the lost run wrote out of touch, merged in later.
      message('m2', TAKER, 'what was the word?'),
      line('a2', { runId: TAKER }),
      line('a3', { runId: LOST })
    ])
    room.yieldRun(THREAD, LOST, 'a2')
    expect(room.lines(THREAD).map((kept) => kept.uuid)).toEqual(['m1', 'a1', 'm2', 'a2'])
  })

  test('without the point the taker had, keeps only its message, out of the CLI session', () => {
    const room = threadsRoom('doc', new Y.Doc(), Promise.resolve())
    room.appendLines(THREAD, [
      message('m2', TAKER, 'what was the word?'),
      line('a2', { runId: TAKER }),
      message('m1', LOST, 'make the button blue'),
      line('a1', { runId: LOST })
    ])
    room.yieldRun(THREAD, LOST, undefined)
    const kept = room.lines(THREAD)
    expect(kept.map((each) => each.uuid)).toEqual(['m2', 'a2', 'm1'])
    expect(kept.at(-1)?.notice).toEqual({ kind: 'unanswered' })
    // A copy that still has the dropped reply does not bring it back.
    room.appendLines(THREAD, [line('a1', { runId: LOST })])
    expect(room.lines(THREAD)).toHaveLength(3)
  })

  test('an unanswered message shows as the person sent it', () => {
    const shown = displayLines(
      [
        line('u1', {
          type: 'user',
          author: 'sskyt',
          runId: LOST,
          attachments: { text: 'make the button blue' },
          raw: '{"type":"system"}',
          notice: { kind: 'unanswered' }
        })
      ],
      'designer'
    )
    expect(shown).toEqual([
      expect.objectContaining({ role: 'user', author: 'sskyt', text: 'make the button blue' })
    ])
  })
})

describe("a page's copy of a Cloud document's threads (03 §2.1)", () => {
  test('refuses what the lock guards until it is in step with the room', () => {
    awaitStep('doc')
    expect(() => requireInStep('doc')).toThrow(
      expect.objectContaining({ code: RPC_ERROR.outOfStep })
    )
    forgetStep('doc')
    expect(() => requireInStep('doc')).not.toThrow()
  })
})
