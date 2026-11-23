import { afterEach, describe, expect, test } from 'bun:test'

import { toRaw } from 'vue'
import * as Y from 'yjs'

import type { ThreadRecord } from '@open-pencil/threads/protocol'

import { hearThreadStream } from '@/app/threads/live/notifications'
import { PEER_ID } from '@/app/threads/live/peer'
import { threadsRoom } from '@/app/threads/live/room'
import { live } from '@/app/threads/live/state'
import {
  decodeThreadStream,
  encodeThreadStream,
  MAX_THREAD_STREAM_TEXT
} from '@/app/threads/live/stream'

const THREAD = 't_0123456789abcdef'
const RUN = 'r_00000001'

function roomRunBy(peer: string | null) {
  const room = threadsRoom('doc', new Y.Doc(), Promise.resolve())
  const record: ThreadRecord = {
    id: THREAD,
    agent: 'a_00000001',
    agentName: 'designer',
    anchors: [],
    title: 'Button',
    state: 'active',
    origin: { kind: 'user', by: 'sskyt' },
    cli: 'claude',
    settings: {},
    sessions: {},
    createdBy: 'sskyt',
    createdAt: '2026-11-23T00:00:00.000Z',
    updatedAt: '2026-11-23T00:00:00.000Z',
    ...(peer && { runner: { peer, user: 'other', since: '2026-11-23T00:00:00.000Z' } })
  }
  room.putThread(record)
  return room
}

afterEach(() => {
  live.runs.clear()
  live.durations.clear()
})

describe('runs other machines stream into a threads room (03 §4.3)', () => {
  test('show the runner’s words as they come, until the run ends', () => {
    const room = roomRunBy('other-peer')
    const hear = (event: Parameters<typeof hearThreadStream>[0]) =>
      hearThreadStream(
        event,
        () => undefined,
        () => room
      )
    const at = { peer: 'other-peer', threadId: THREAD, runId: RUN }

    // The first words may come before the start.
    hear({ type: 'delta', ...at, text: 'Hello' })
    hear({ type: 'run', ...at })
    hear({ type: 'delta', ...at, text: ', world' })
    hear({
      type: 'tool',
      ...at,
      callId: 'c1',
      name: 'set_fill',
      detail: 'Button',
      status: 'running'
    })
    hear({
      type: 'tool',
      ...at,
      callId: 'c1',
      name: 'set_fill',
      detail: 'Button',
      status: 'ok',
      summary: 'done'
    })
    // The live state is reactive; its plain copy is what is compared.
    expect(structuredClone(toRaw(live.runs.get(THREAD)))).toMatchObject({
      runId: RUN,
      text: 'Hello, world\n\n',
      tools: [{ callId: 'c1', name: 'set_fill', status: 'ok', output: 'done' }]
    })

    hear({ type: 'end', ...at, durationMs: 1_200 })
    expect(live.runs.has(THREAD)).toBe(false)
    expect(live.durations.get(RUN)).toBe(1_200)
  })

  test('ignore a peer the record does not name as its runner, and this page’s own', () => {
    const hearFrom = (runner: string | null, peer: string) =>
      hearThreadStream(
        { type: 'run', peer, threadId: THREAD, runId: RUN },
        () => undefined,
        () => roomRunBy(runner)
      )
    hearFrom('runner-peer', 'someone-else')
    hearFrom(null, 'someone-else')
    hearFrom(PEER_ID, PEER_ID)
    expect(live.runs.has(THREAD)).toBe(false)
  })

  test('split a long delta into messages each within the limit', () => {
    const text = 'x'.repeat(MAX_THREAD_STREAM_TEXT * 2 + 5)
    const messages = encodeThreadStream({
      type: 'delta',
      peer: 'p',
      threadId: THREAD,
      runId: RUN,
      text
    })
    expect(messages).toHaveLength(3)
    const decoded = messages.map(decodeThreadStream)
    expect(decoded.map((event) => (event?.type === 'delta' ? event.text : '')).join('')).toBe(text)
    expect(decodeThreadStream(new TextEncoder().encode('{"type":"delta"}'))).toBeNull()
  })
})
