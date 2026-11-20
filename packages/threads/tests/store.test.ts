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
    const path = join(mkdtempSync(join(tmpdir(), 'openfigma-store-')), 'threads.db')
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
