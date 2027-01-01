import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'

import { asDouble } from '@open-pencil/test-support/doubles'

import { leaveRefusedRoom } from '@/app/cloud/rooms/live'
import { cloudRoomsRefused, rejoinOnceSaved } from '@/app/cloud/rooms/refusals'
import type { EditorStore } from '@/app/editor/session'
import { createMemoryLocalCanvasStore, getLocalCanvasStore } from '@/app/storage/local-store'
import { resetLocalCanvasStoreForTests } from '@/app/storage/local-store/store'
import { emitStorageWorkspaceEvent } from '@/app/storage/workspace/events'
import { closeTab, createTab } from '@/app/tabs'

import {
  cloudRoomId,
  openedCopies,
  openRoom,
  runCleanups,
  startRelay,
  until
} from '#tests/helpers/collab/cloud'

const LOCATION = { providerId: 'test-provider', profileId: 'server', containerId: 'workspace' }

beforeEach(() => resetLocalCanvasStoreForTests(createMemoryLocalCanvasStore()))
afterEach(async () => {
  await runCleanups()
  resetLocalCanvasStoreForTests()
})

describe('the room a refused tab leaves', () => {
  test('starts over only when the tab holds all the room did', async () => {
    const id = crypto.randomUUID()
    const relay = await startRelay()
    const [first, second] = await openedCopies(2)
    if (!first || !second) throw new Error('Expected two tabs')
    const a = openRoom(relay, first, { documentId: id, name: 'ann' })
    // Before the relay answers, the room may hold edits this tab never saw.
    expect(a.leaving(true)).toBeNull()
    await until(() => a.session.roomHasDocument())
    expect(a.leaving(true)).toEqual({ roomId: cloudRoomId(id), began: true })
    expect(a.leaving(false)).toEqual({ roomId: cloudRoomId(id), began: true })

    const b = openRoom(relay, second, { documentId: id, name: 'ben' })
    await until(() => b.leaving(true) !== null && a.leaving(false) === null)
    // A full room takes nobody's edits; one that turned only this tab away still takes the other's.
    expect(b.leaving(true)).toEqual({ roomId: cloudRoomId(id), began: false })
    expect(a.leaving(true)).toEqual({ roomId: cloudRoomId(id), began: true })
  })

  test('is named by what the tab saves from then on', () => {
    const saved: (string | null)[] = []
    const store = asDouble<EditorStore>({
      state: { autosaveEnabled: false, leftRoom: null },
      getStorageBinding: () => ({ ...LOCATION, documentId: 'document' }),
      saveFigFile: async () => {
        saved.push(store.state.leftRoom)
        return true
      }
    })
    const access = { permission: 'edit', canSave: true } as const
    leaveRefusedRoom(store, access, { tooLarge: true }, { roomId: 'room-1', began: false })
    leaveRefusedRoom(store, access, { tooLarge: false })
    expect(saved).toEqual(['room-1', null])
  })
})

describe('joining again after a refusal', () => {
  async function refusedTab() {
    const opened = createTab()
    const { store } = opened
    store.getStorageBinding = () => ({ ...LOCATION, documentId: 'document' })
    leaveRefusedRoom(store, { permission: 'view', canSave: false }, { tooLarge: true })
    await getLocalCanvasStore().writeCanvas({
      ...LOCATION,
      id: 'document',
      name: 'Doc',
      figBytes: new Uint8Array([1]),
      remoteRevision: 'r1',
      syncStatus: 'synced'
    })
    const synced = async () => {
      emitStorageWorkspaceEvent({ ...LOCATION, documentId: 'document', kind: 'synced' })
      await new Promise((resolve) => {
        setTimeout(resolve, 10)
      })
    }
    return { store, synced, close: () => closeTab(opened.id, 'discard') }
  }

  test('waits for the room to start over, then happens once', async () => {
    const { store, synced, close } = await refusedTab()
    let startedOver = false
    let joins = 0
    const join = async () => {
      joins++
    }
    rejoinOnceSaved(store, async () => startedOver, join)
    // A server that keeps the old room would put its older copy over the saved edits.
    await synced()
    expect(joins).toBe(0)
    startedOver = true
    await synced()
    expect(joins).toBe(1)
    // The join ended without a room, so the tab says so and does not try for ever.
    expect(cloudRoomsRefused.value.has(store)).toBe(true)
    rejoinOnceSaved(store, async () => true, join)
    await synced()
    expect(joins).toBe(1)
    await close()
  })

  test('waits for a save that holds every edit', async () => {
    const { store, synced, close } = await refusedTab()
    let joins = 0
    rejoinOnceSaved(
      store,
      async () => true,
      async () => {
        joins++
      }
    )
    store.markDocumentChanged()
    await synced()
    expect(joins).toBe(0)
    store.markDocumentSaved()
    await synced()
    expect(joins).toBe(1)
    await close()
  })
})
