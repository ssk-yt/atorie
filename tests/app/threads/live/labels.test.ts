import { describe, expect, test } from 'bun:test'

import * as Y from 'yjs'

import type { RunRecord, ThreadRecord } from '@open-pencil/threads/protocol'

import { shownState } from '@/app/threads/live/labels'
import { threadsRoom } from '@/app/threads/live/room'

const THREAD = 't_00000000000000a1'

const record = (state: ThreadRecord['state']): ThreadRecord => ({
  id: THREAD,
  agent: 'a_0000000d',
  agentName: 'designer',
  anchors: [],
  title: 'stop',
  state,
  origin: { kind: 'user', by: 'me' },
  cli: 'claude',
  settings: {},
  sessions: {},
  createdBy: 'me',
  createdAt: '2026-12-05T00:00:00.000Z',
  updatedAt: '2026-12-05T00:00:00.000Z'
})

const run = (seq: number, result: RunRecord['result']): RunRecord => ({
  id: `r_0000000${seq}`,
  threadId: THREAD,
  seq,
  trigger: 'user',
  startedBy: 'me',
  startedAt: '2026-12-05T00:00:00.000Z',
  result,
  changes: { count: 0, steps: 0, keptBy: 'p1' },
  outbound: []
})

async function room() {
  const opened = threadsRoom('d_00000000000000a1', new Y.Doc(), Promise.resolve())
  await opened.ready
  return opened
}

describe('the mark of a thread someone stopped', () => {
  test('is apart from done while its last run is the one stopped', async () => {
    const opened = await room()
    opened.putRun(run(1, 'success'))
    expect(shownState(record('complete'), opened)).toBe('complete')
    opened.putRun(run(2, 'interrupted'))
    expect(shownState(record('complete'), opened)).toBe('stopped')
    opened.putRun(run(3, 'success'))
    expect(shownState(record('complete'), opened)).toBe('complete')
  })

  test('is what the run before says once the stopped one was taken back', async () => {
    const opened = await room()
    opened.putRun(run(1, 'success'))
    opened.putRun({
      ...run(2, 'interrupted'),
      reverted: { at: '2026-12-05T00:00:00.000Z', by: 'me', conflicts: 0 }
    })
    expect(shownState(record('complete'), opened)).toBe('complete')
  })

  test('leaves every other state as it is', async () => {
    const opened = await room()
    opened.putRun(run(1, 'interrupted'))
    expect(shownState(record('active'), opened)).toBe('active')
    expect(shownState(record('awaitingInput'), opened)).toBe('awaitingInput')
    expect(shownState(record('complete'), null)).toBe('complete')
  })
})
