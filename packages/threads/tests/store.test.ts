import { Database } from 'bun:sqlite'
import { describe, expect, test } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { openStore } from '#threads/store/db'
import { MIGRATIONS } from '#threads/store/migrations'

const DAY = 24 * 60 * 60 * 1000

describe("the Companion's own record", () => {
  test('applies each migration once, and keeps what it holds across a restart', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'atorie-store-')), 'threads.db')
    const first = openStore(path)
    first.settings.set('maxParallel', 4)
    first.remembered.add('t_1', 'mcp__openpencil__eval')
    first.close()

    const again = openStore(path)
    expect(again.settings.get('maxParallel')).toBe(4)
    expect(again.remembered.list('t_1')).toEqual(['mcp__openpencil__eval'])
    again.close()
    const raw = new Database(path)
    expect(raw.query('PRAGMA user_version').get()).toEqual({ user_version: MIGRATIONS.length })
    raw.close()
  })

  test('a record from before the other CLIs keeps its sessions, and takes theirs', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'atorie-store-')), 'threads.db')
    const old = new Database(path)
    old.exec(MIGRATIONS[0] ?? '')
    old.exec('PRAGMA user_version = 1')
    old.exec(
      "INSERT INTO sessions (thread_id, document_id, cli, session_id, cwd) VALUES ('t_1', 'd', 'claude', 's', '/tmp')"
    )
    old.close()
    const store = openStore(path)
    const at = { documentId: 'd', sessionId: 's', cwd: '/tmp' }
    store.sessions.opened({ threadId: 't_2', cli: 'agy', ...at })
    store.close()
    const raw = new Database(path)
    expect(raw.query('SELECT thread_id, cli FROM sessions ORDER BY thread_id').all()).toEqual([
      { thread_id: 't_1', cli: 'claude' },
      { thread_id: 't_2', cli: 'agy' }
    ])
    raw.close()
  })

  test('numbers events, and gives a document what came after a number', () => {
    const store = openStore(':memory:')
    const one = store.events.add('d_1', 't_1', 'run.started', { a: 1 })
    store.events.add('d_2', 't_2', 'run.started', { b: 1 })
    const three = store.events.add('d_1', 't_1', 'run.ended', { a: 2 })
    expect(store.events.latest('d_1')).toBe(three)
    expect(store.events.since('d_1', one)).toEqual([
      { seq: three, method: 'run.ended', params: { a: 2 } }
    ])
    store.close()
  })

  test('cleans out events older than a week', () => {
    const store = openStore(':memory:')
    store.events.add('d_1', undefined, 'thread.state', {})
    store.cleanup(Date.now() + 8 * DAY)
    expect(store.events.since('d_1', 0)).toEqual([])
    store.close()
  })
})

test('the runs an app from before the note of them left are found in its event log', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'threads-')), 'threads.db')
  const old = new Database(path, { create: true })
  for (const sql of MIGRATIONS.slice(0, 3)) old.exec(sql)
  old.exec('PRAGMA user_version = 3')
  const at = new Date().toISOString()
  const event = (threadId: string, method: string, params: object) =>
    old
      .query(
        'INSERT INTO events (document_id, thread_id, method, params, created_at) VALUES (?, ?, ?, ?, ?)'
      )
      .run('d_1', threadId, method, JSON.stringify(params), at)
  event('t_1', 'run.started', { runId: 'r_1' })
  event('t_2', 'run.started', { runId: 'r_2' })
  event('t_1', 'run.started', { runId: 'r_3' })
  event('t_1', 'thread.state', { state: 'active' })
  old.close()

  const store = openStore(path)
  // A thread's lock is its last run's.
  expect(store.unsettled.list().sort((a, b) => a.runId.localeCompare(b.runId))).toEqual([
    { runId: 'r_2', threadId: 't_2', documentId: 'd_1' },
    { runId: 'r_3', threadId: 't_1', documentId: 'd_1' }
  ])
  store.close()
})
