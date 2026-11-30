import 'fake-indexeddb/auto'
import { describe, expect, test } from 'bun:test'

import { IndexeddbPersistence } from 'y-indexeddb'
import * as Y from 'yjs'

import { moveRenamedStorage } from '@/app/storage/renamed'

class MemoryStorage implements Storage {
  private readonly items = new Map<string, string>()
  get length() {
    return this.items.size
  }
  clear() {
    this.items.clear()
  }
  getItem(key: string) {
    return this.items.get(key) ?? null
  }
  key(index: number) {
    return [...this.items.keys()][index] ?? null
  }
  removeItem(key: string) {
    this.items.delete(key)
  }
  setItem(key: string, value: string) {
    this.items.set(key, value)
  }
}

async function databaseNames(): Promise<string[]> {
  return (await indexedDB.databases()).flatMap((entry) => (entry.name ? [entry.name] : []))
}

function answer<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.addEventListener('success', () => {
      resolve(request.result)
    })
    request.addEventListener('error', () => {
      reject(request.error ?? new Error('failed'))
    })
  })
}

describe('what a browser kept under the name from before the rename', () => {
  test('settings move to the new names, and one already kept there stays', async () => {
    const local = new MemoryStorage()
    local.setItem('openfigma:prefs', '{"shrink":1}')
    local.setItem('openfigma:d_1:drafts', '{"t":"draft"}')
    local.setItem('openfigma:companion', '"old"')
    local.setItem('atorie:companion', '"new"')
    local.setItem('open-pencil:other', 'kept')
    const session = new MemoryStorage()
    session.setItem('openfigma:threads:peer', 'abcd')

    await moveRenamedStorage([local, session])

    expect(local.getItem('atorie:prefs')).toBe('{"shrink":1}')
    expect(local.getItem('atorie:d_1:drafts')).toBe('{"t":"draft"}')
    expect(local.getItem('atorie:companion')).toBe('"new"')
    expect(local.getItem('open-pencil:other')).toBe('kept')
    expect(local.getItem('openfigma:prefs')).toBeNull()
    expect(local.getItem('openfigma:companion')).toBeNull()
    expect(session.getItem('atorie:threads:peer')).toBe('abcd')
  })

  test('a document’s threads move to the new database, as the room reads them', async () => {
    const before = new Y.Doc()
    const old = new IndexeddbPersistence('openfigma-threads:d_00000000000000aa', before)
    await old.whenSynced
    before.getMap('threads').set('t_1', { title: 'kept' })
    await new Promise((resolve) => {
      setTimeout(resolve, 50)
    })
    await old.destroy()

    await moveRenamedStorage([])

    const names = await databaseNames()
    expect(names).toContain('atorie-threads:d_00000000000000aa')
    expect(names).not.toContain('openfigma-threads:d_00000000000000aa')
    const after = new Y.Doc()
    const moved = new IndexeddbPersistence('atorie-threads:d_00000000000000aa', after)
    await moved.whenSynced
    expect(after.getMap('threads').get('t_1')).toEqual({ title: 'kept' })
    await moved.destroy()
  })

  test('a database keeps its version, its stores, their keys, and their indexes', async () => {
    const opening = indexedDB.open('openfigma-thread-runs', 3)
    opening.addEventListener('upgradeneeded', () => {
      const runs = opening.result.createObjectStore('runs', { keyPath: 'id' })
      runs.createIndex('byThread', 'thread')
      opening.result.createObjectStore('loose')
    })
    const database = await answer(opening)
    const writing = database.transaction(['runs', 'loose'], 'readwrite')
    writing.objectStore('runs').put({ id: 'r_1', thread: 't_1' })
    writing.objectStore('loose').put('value', 'key')
    await new Promise((resolve) => {
      writing.addEventListener('complete', resolve)
    })
    database.close()

    await moveRenamedStorage([])

    const moved = await answer(indexedDB.open('atorie-thread-runs'))
    expect(moved.version).toBe(3)
    const reading = moved.transaction(['runs', 'loose'], 'readonly')
    const byThread = await answer(reading.objectStore('runs').index('byThread').get('t_1'))
    expect(byThread).toEqual({ id: 'r_1', thread: 't_1' })
    expect(await answer(reading.objectStore('loose').get('key'))).toBe('value')
    moved.close()
    expect(await databaseNames()).not.toContain('openfigma-thread-runs')
  })
})
