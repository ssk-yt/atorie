import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'

import { effectScope } from 'vue'

import { asDouble } from '@open-pencil/test-support/doubles'

import { followRoomConflicts, type RoomConflicts } from '@/app/cloud/rooms/conflicts'
import { saveRoomDocument, stopWithTab } from '@/app/cloud/rooms/live'
import type { EditorStore } from '@/app/editor/session'
import { createMemoryLocalCanvasStore, getLocalCanvasStore } from '@/app/storage/local-store'
import { resetLocalCanvasStoreForTests } from '@/app/storage/local-store/store'
import { createMemoryOutbox, getOutbox, resetOutboxForTests } from '@/app/storage/sync'
import { emitStorageWorkspaceEvent } from '@/app/storage/workspace/events'

import {
  cleanups,
  openedTwice,
  openRoom,
  runCleanups,
  startRelay,
  until
} from '#tests/helpers/collab/cloud'

const LOCATION = { providerId: 'test-provider', profileId: 'server', containerId: 'workspace' }
const ID = 'document'

beforeEach(() => {
  resetLocalCanvasStoreForTests(createMemoryLocalCanvasStore())
  resetOutboxForTests(createMemoryOutbox())
})

afterEach(async () => {
  await runCleanups()
  resetLocalCanvasStoreForTests()
  resetOutboxForTests()
})

const settled = () =>
  new Promise((resolve) => {
    setTimeout(resolve, 10)
  })
const status = async (id = ID) => (await getLocalCanvasStore().getMeta(id))?.syncStatus

async function keepLocally(syncStatus: 'synced' | 'conflict', id = ID) {
  await getLocalCanvasStore().writeCanvas({
    ...LOCATION,
    id,
    name: 'Doc',
    figBytes: new Uint8Array([1]),
    remoteRevision: 'r1',
    syncStatus
  })
}

/** The upload a tab had on its way when the server refused its revision. */
async function conflict(id = ID) {
  await getOutbox().enqueue({ canvasId: id, type: 'putCanvas', revision: 1 })
  await getLocalCanvasStore().updateMeta(id, { syncStatus: 'conflict', conflictRevision: 'r2' })
  emitStorageWorkspaceEvent({ ...LOCATION, documentId: id, kind: 'changed' })
  await settled()
}

function follow(stored: () => Promise<boolean>): RoomConflicts {
  const scope = effectScope(true)
  cleanups.push(() => scope.stop())
  const store = asDouble<EditorStore>({
    getStorageBinding: () => ({ ...LOCATION, documentId: ID })
  })
  const conflicts = scope.run(() => followRoomConflicts(store))
  if (!conflicts) throw new Error('Expected the scope to run')
  conflicts.settleThrough(stored)
  return conflicts
}

describe('a conflict in a room', () => {
  test('ends once the saver has stored the room’s document', async () => {
    await keepLocally('synced')
    let asked = 0
    follow(async () => {
      asked++
      return true
    })
    await settled()
    await conflict()
    expect(asked).toBe(1)
    expect(await status()).toBe('synced')
    expect(await getOutbox().list()).toEqual([])
    // The copy here is older than the server's, so opening the document downloads it again.
    expect((await getLocalCanvasStore().getMeta(ID))?.remoteRevision).toBe('r1')
  })

  test('stays, with its upload, while nobody stored the room’s document', async () => {
    await keepLocally('synced')
    const conflicts = follow(async () => false)
    await settled()
    await conflict()
    expect(await status()).toBe('conflict')
    expect(await getOutbox().list()).toHaveLength(1)
    expect(await conflicts.fromRoom()).toBe(true)
  })

  test('stays for the person when it is from before the room, which may lack its edits', async () => {
    await keepLocally('conflict')
    let asked = 0
    const conflicts = follow(async () => {
      asked++
      return true
    })
    await settled()
    await conflict()
    expect(asked).toBe(0)
    expect(await status()).toBe('conflict')
    expect(await conflicts.fromRoom()).toBe(false)
  })
})

describe('Save in a room', () => {
  function tab(savedElsewhere: boolean, uploaded: boolean) {
    const calls = { saves: 0, asks: 0 }
    const store = asDouble<EditorStore>({
      saveFigFile: async () => {
        calls.saves++
        return true
      }
    })
    stopWithTab(store, {
      stop: () => undefined,
      savedElsewhere: () => savedElsewhere,
      upload: async () => {
        calls.asks++
        return uploaded
      }
    })
    return { store, calls }
  }

  test('asks the saver instead of uploading over a revision this tab has not seen', async () => {
    const { store, calls } = tab(true, true)
    expect(await saveRoomDocument(store)).toBe(true)
    expect(calls).toEqual({ saves: 0, asks: 1 })
  })

  test('fails when the saver could not store it, rather than pass for saved', async () => {
    const { store, calls } = tab(true, false)
    await expect(saveRoomDocument(store)).rejects.toThrow()
    expect(calls.saves).toBe(0)
  })

  test('saves here when this tab is the saver, or in no room', async () => {
    const saver = tab(false, true)
    expect(await saveRoomDocument(saver.store)).toBe(true)
    expect(saver.calls).toEqual({ saves: 1, asks: 0 })
    let saves = 0
    const alone = asDouble<EditorStore>({
      saveFigFile: async () => {
        saves++
        return true
      }
    })
    expect(await saveRoomDocument(alone)).toBe(true)
    expect(saves).toBe(1)
  })

  test('knows which of two tabs saves, and carries a question to it', async () => {
    const relay = await startRelay()
    const [first, second] = await openedTwice()
    const documentId = crypto.randomUUID()
    let uploads = 0
    const uploadNow = async () => {
      uploads++
      return true
    }
    const rooms = [first, second].map((store, index) =>
      openRoom(relay, store, { documentId, name: `Tab ${index}`, uploadNow })
    )
    await until(() => rooms.every((room) => room.session.peers.value.length > 0))
    await until(() => rooms.filter((room) => room.savedElsewhere()).length === 1)
    const other = rooms.find((room) => room.savedElsewhere())
    expect(await other?.upload()).toBe(true)
    expect(uploads).toBe(1)
  })
})
