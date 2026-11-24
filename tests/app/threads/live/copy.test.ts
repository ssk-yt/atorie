import { describe, expect, test } from 'bun:test'

import type { AgentDef, ThreadRecord, TranscriptLine } from '@open-pencil/threads/protocol'

import { copiedSnapshot } from '@/app/threads/live/copy'
import type { ThreadsSnapshot } from '@/app/threads/live/file'
import { templateAgents } from '@/app/threads/live/templates'

const PARENT = 't_0000000000000001'
const CHILD = 't_0000000000000002'
const SESSION = '0b5a0a52-58c6-4f87-9d2e-2c7c3a0c0f11'
const AGENT: AgentDef = templateAgents()[0] ?? expect.unreachable()

function record(id: string, fields: Partial<ThreadRecord> = {}): ThreadRecord {
  return {
    id,
    agent: AGENT.id,
    agentName: 'designer',
    anchors: [],
    title: id,
    state: 'complete',
    origin: { kind: 'user', by: 'sskyt' },
    cli: 'claude',
    settings: {},
    sessions: {},
    createdBy: 'sskyt',
    createdAt: '2026-11-20T00:00:00.000Z',
    updatedAt: '2026-11-20T00:00:00.000Z',
    ...fields
  }
}

const line = (uuid: string, raw: string): TranscriptLine => ({
  uuid,
  cli: 'claude',
  type: 'assistant',
  ts: '2026-11-20T00:01:00.000Z',
  raw,
  runId: 'r_00000001'
})

const SNAPSHOT: ThreadsSnapshot = {
  v: 1,
  threads: [
    record(PARENT, {
      state: 'active',
      runner: { peer: 'p1', user: 'sskyt', since: '2026-11-20T00:00:00.000Z', run: 'r_00000001' },
      sessions: { claude: { id: SESSION } }
    }),
    record(CHILD, { origin: { kind: 'thread', thread: PARENT } })
  ],
  lines: {
    [PARENT]: [line('u1', `{"sessionId":"${SESSION}","text":"started ${CHILD}"}`)],
    [CHILD]: []
  },
  agents: [AGENT],
  runs: [
    {
      id: 'r_00000001',
      threadId: PARENT,
      seq: 1,
      trigger: 'user',
      startedBy: 'sskyt',
      startedAt: '2026-11-20T00:00:00.000Z',
      changes: { count: 0, steps: 0, keptBy: 'p1' },
      outbound: []
    }
  ]
}

describe('a Cloud document copied with its threads (06 §2.5)', () => {
  test('every thread and CLI session gets a new ID, everywhere it is named', () => {
    const copied = copiedSnapshot(SNAPSHOT, true)
    const ids = copied?.threads.map((thread) => thread.id) ?? []
    expect(ids).toHaveLength(2)
    expect(ids).not.toContain(PARENT)
    expect(ids).not.toContain(CHILD)
    const [parent, child] = ids
    expect(Object.keys(copied?.lines ?? {}).toSorted()).toEqual([...ids].toSorted())
    expect(copied?.threads[1]?.origin).toEqual({ kind: 'thread', thread: parent })
    const raw = copied?.lines[parent ?? '']?.[0]?.raw ?? ''
    expect(raw).toContain(`started ${child}`)
    expect(raw).not.toContain(SESSION)
    expect(raw).toContain(copied?.threads[0]?.sessions.claude?.id ?? 'missing')
  })

  test('no machine runs a copied thread; one that was going stopped, and runs stay behind', () => {
    const copied = copiedSnapshot(SNAPSHOT, true)
    expect(copied?.threads[0]?.runner).toBeUndefined()
    expect(copied?.threads[0]).toMatchObject({ state: 'error', stateReason: 'copied' })
    expect(copied?.threads[1]?.state).toBe('complete')
    expect(copied?.runs).toEqual([])
  })

  test('without the threads, only the agents go', () => {
    expect(copiedSnapshot(SNAPSHOT, false)).toEqual({
      v: 1,
      threads: [],
      lines: {},
      agents: [AGENT]
    })
  })
})
