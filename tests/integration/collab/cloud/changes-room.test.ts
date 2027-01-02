import 'fake-indexeddb/auto'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  setDefaultTimeout,
  test
} from 'bun:test'

import { isEqual } from 'es-toolkit'
import { watch } from 'vue'

import { exportFigFile, parseFigFile } from '@open-pencil/core/io/formats/fig'
import { initCodec } from '@open-pencil/kiwi/fig/codec'
import { SceneGraph } from '@open-pencil/scene-graph'

import { leaveCloudRoom, restartCloudRoom, startCloudRoom } from '@/app/cloud/rooms/live'
import { cloudRoomsRefused, cloudRoomsTooLarge } from '@/app/cloud/rooms/refusals'
import { cloudServers, removeCloudServer } from '@/app/cloud/servers/store'
import { roomForStore } from '@/app/collab/rooms'
import type { EditorStore } from '@/app/editor/session'
import { storageLocationOf } from '@/app/integrations/storage'
import { createMemoryLocalCanvasStore, getLocalCanvasStore } from '@/app/storage/local-store'
import { resetLocalCanvasStoreForTests } from '@/app/storage/local-store/store'
import {
  createMemoryOutbox,
  kickSyncEngine,
  persistStorageCanvasLocally,
  resetOutboxForTests
} from '@/app/storage/sync'
import { syncUIState } from '@/app/storage/sync/status'
import { closeTab, getTabForStore } from '@/app/tabs'

import { serveCloudDocument } from '#tests/helpers/cloud/documents-server'
import { cleanups, runCleanups, until } from '#tests/helpers/collab/cloud'
import { startTestRelay } from '#tests/helpers/collab/relay-server'

// A room waits a second before it counts a revision it has not heard of as stored outside it.
setDefaultTimeout(20_000)

beforeEach(async () => {
  // Showing a document waits for the frame that fits it to the window.
  Object.assign(globalThis, {
    requestAnimationFrame: (run: FrameRequestCallback) =>
      setTimeout(() => run(performance.now()), 0),
    cancelAnimationFrame: clearTimeout
  })
  await initCodec()
  resetLocalCanvasStoreForTests(createMemoryLocalCanvasStore())
  resetOutboxForTests(createMemoryOutbox())
})

afterEach(async () => {
  await runCleanups()
  for (const server of cloudServers.value) removeCloudServer(server.id)
  resetLocalCanvasStoreForTests()
  resetOutboxForTests()
})

/** A document of `names` cards, as a file. */
async function cards(names: readonly string[]): Promise<Uint8Array> {
  const graph = new SceneGraph()
  const page = graph.getPages()[0]
  if (!page) throw new Error('Expected a page')
  for (const name of names) graph.createNode('RECTANGLE', page.id, { name })
  return exportFigFile(graph)
}

/** `file` with one more card, as an app that is in no room leaves it. */
async function withCard(file: Uint8Array, name: string): Promise<Uint8Array> {
  const graph = await parseFigFile(Uint8Array.from(file).buffer)
  const page = graph.getPages()[0]
  if (!page) throw new Error('Expected a page')
  graph.createNode('RECTANGLE', page.id, { name })
  return exportFigFile(graph)
}

async function serve(
  names: readonly string[],
  {
    maximumRoomBytes,
    ...options
  }: NonNullable<Parameters<typeof serveCloudDocument>[2]> & { maximumRoomBytes?: number } = {}
) {
  const relay = await startTestRelay({ maximumRoomBytes })
  cleanups.push(() => relay.close())
  const server = await serveCloudDocument(relay, await cards(names), options)
  cleanups.push(() => server.stop())
  async function open() {
    const store = await server.open()
    cleanups.push(() => {
      leaveCloudRoom(store)
      const tab = getTabForStore(store)
      if (tab) closeTab(tab.id)
    })
    return store
  }
  return {
    ...server,
    relay,
    open,
    /** Opens the document and follows its room. */
    async enter() {
      const store = await open()
      await startCloudRoom(store)
      await until(() => store.state.roomKeepsEdits, 2000)
      return store
    }
  }
}

/** Has the app find itself offline until the returned function is called. */
function goOffline(): () => void {
  // Other tests of the same process may have taken `navigator` away.
  const before = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: false }, configurable: true })
  return () => {
    if (before) Object.defineProperty(globalThis, 'navigator', before)
    else Reflect.deleteProperty(globalThis, 'navigator')
  }
}

/** The document already has a room of changes. */
const CHANGES = { roomFormat: 'changes' } as const

function card(store: EditorStore, name: string) {
  return [...store.graph.getAllNodes()].find((node) => node.name === name)
}

function names(graph: SceneGraph): string[] {
  const page = graph.getPages()[0]
  return (page?.childIds ?? []).map((id) => graph.getNode(id)?.name ?? '').toSorted()
}

function rename(store: EditorStore, from: string, to: string) {
  const node = card(store, from)
  if (!node) throw new Error(`Expected a card named ${from}`)
  store.updateNodeWithUndo(node.id, { name: to }, 'Rename')
}

function draw(store: EditorStore, name: string) {
  const page = store.graph.getPages()[0]
  if (!page) throw new Error('Expected a page')
  store.graph.createNode('RECTANGLE', page.id, { name })
}

const sessionOf = (store: EditorStore) => {
  const session = roomForStore(store)
  if (!session) throw new Error('Expected the tab to be in its room')
  return session
}
const isSaver = (store: EditorStore) => store.state.autosaveEnabled

const pause = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms)
  })

/** Has whichever tab saves for the room store what it holds, and waits until the room knows. */
async function saveRoom(stores: readonly EditorStore[]) {
  for (let attempt = 0; attempt < 300; attempt++) {
    // A tab that opens the file again meanwhile has another session, and another may save.
    const saver = stores.find((store) => isSaver(store) && store.state.roomKeepsEdits)
    if (saver?.hasUnsavedChanges()) await saver.saveFigFile()
    await kickSyncEngine()
    const session = saver && roomForStore(saver)
    if (session && !session.saves.unsaved() && !saver.hasUnsavedChanges()) return
    await pause(20)
  }
  throw new Error('The room was not saved')
}

const storedNames = async (bytes: Uint8Array) =>
  names(await parseFigFile(Uint8Array.from(bytes).buffer))

/** How many entries a tab has of the room's changes. */
const held = (store: EditorStore) => {
  const changes = sessionOf(store).changes
  if (!changes) throw new Error('Expected a room of changes')
  return changes.size()
}

describe('a room of changes', () => {
  test('carries edits between tabs, and holds none of the rest of the document', async () => {
    const server = await serve(['A', 'B', 'C'], CHANGES)
    const grace = await server.enter()
    const ada = await server.enter()
    expect(held(grace)).toBe(0)

    rename(grace, 'A', 'A, by Grace')
    draw(ada, 'D, by Ada')
    await until(() => !!card(ada, 'A, by Grace') && !!card(grace, 'D, by Ada'))
    const drawn = ['A, by Grace', 'B', 'C', 'D, by Ada']
    expect(names(grace.graph)).toEqual(drawn)
    expect(names(ada.graph)).toEqual(drawn)
    expect([grace, ada].filter(isSaver)).toHaveLength(1)
  })

  test('is emptied once its edits are stored, and who opens the file next has them all', async () => {
    const server = await serve(['A', 'B', 'C'], CHANGES)
    const grace = await server.enter()
    const ada = await server.enter()
    rename(grace, 'A', 'A2')
    rename(ada, 'B', 'B2')
    await until(() => !!card(ada, 'A2') && !!card(grace, 'B2'))
    await saveRoom([grace, ada])

    expect(await storedNames(server.latest().bytes)).toEqual(['A2', 'B2', 'C'])
    await until(() => held(grace) === 0 && held(ada) === 0)
    expect(server.revisions.length).toBeGreaterThan(1)

    rename(ada, 'C', 'C2')
    const late = await server.enter()
    await until(() => !!card(late, 'C2'))
    expect(names(late.graph)).toEqual(['A2', 'B2', 'C2'])
    rename(late, 'C2', 'C3')
    await until(() => !!card(grace, 'C3') && !!card(ada, 'C3'))
  })

  test('takes the stored file again in a tab that opened an older one', async () => {
    const server = await serve(['A', 'B'], CHANGES)
    const early = await server.open()
    const grace = await server.enter()
    rename(grace, 'A', 'A2')
    await saveRoom([grace])
    await until(() => held(grace) === 0)
    // The device's copy is the new revision now, which says nothing of what this tab shows.
    expect((await getLocalCanvasStore().getMeta(server.documentId))?.remoteRevision).toBe(
      server.latest().id
    )
    expect(names(early.graph)).toEqual(['A', 'B'])
    await startCloudRoom(early)
    await until(() => early.state.roomKeepsEdits, 2000)
    expect(names(early.graph)).toEqual(['A2', 'B'])
  })

  test('has everyone open the file again when someone outside the room stored it', async () => {
    const server = await serve(['A', 'B'], CHANGES)
    const grace = await server.enter()
    const ada = await server.enter()
    await server.saveElsewhere(await withCard(server.latest().bytes, 'From outside'))
    rename(ada, 'A', 'A2')
    await until(() => !!card(grace, 'A2'))
    const saver = [grace, ada].find(isSaver)
    await until(() => saver?.hasUnsavedChanges() === true)
    await saver?.saveFigFile()
    await kickSyncEngine()

    const everything = ['A2', 'B', 'From outside']
    await until(
      () =>
        [grace, ada].every(
          (store) => store.state.roomKeepsEdits && isEqual(names(store.graph), everything)
        ),
      3000
    )
    await saveRoom([grace, ada])
    expect(await storedNames(server.latest().bytes)).toEqual(everything)
  })

  test('keeps what a tab drew before it joined', async () => {
    const server = await serve(['A'], CHANGES)
    const grace = await server.enter()
    const ada = await server.open()
    draw(ada, 'Drawn early')
    await startCloudRoom(ada)
    await until(() => ada.state.roomKeepsEdits, 3000)
    await until(() => !!card(grace, 'Drawn early') && !!card(ada, 'Drawn early'), 3000)
  })

  test('keeps what a tab draws while it is on its way in', async () => {
    const server = await serve(['A'], CHANGES)
    const grace = await server.enter()
    const ada = await server.open()
    const entering = startCloudRoom(ada)
    for (let stroke = 0; !ada.state.roomKeepsEdits && stroke < 400; stroke++) {
      draw(ada, `Stroke ${stroke}`)
      await pause(5)
    }
    await entering
    await until(() => ada.state.roomKeepsEdits, 5000)
    await until(() => isEqual(names(grace.graph), names(ada.graph)), 3000)
    expect(names(ada.graph)).toContain('Stroke 0')
  })

  test('keeps edits made since the last save through leaving and joining again', async () => {
    const server = await serve(['A', 'B'], CHANGES)
    const grace = await server.enter()
    const ada = await server.enter()
    rename(ada, 'B', 'B2')
    await until(() => !!card(grace, 'B2'))
    await restartCloudRoom(ada)
    await until(() => ada.state.roomKeepsEdits && !!card(ada, 'B2'), 3000)
    expect(names(ada.graph)).toEqual(['A', 'B2'])
  })

  test('shows a viewer the edits and takes none of theirs', async () => {
    const server = await serve(['A'], CHANGES)
    server.access.permission = 'view'
    const viewer = await server.open()
    await startCloudRoom(viewer)
    server.access.permission = 'edit'
    const grace = await server.enter()
    // The viewer asks again when it has to open a later save.
    server.access.permission = 'view'
    rename(grace, 'A', 'A2')
    await until(() => viewer.state.roomKeepsEdits && !!card(viewer, 'A2'), 3000)
    expect(isSaver(viewer)).toBe(false)
    expect(viewer.state.hostRestrictions.readOnly).toBe(true)
  })

  test('keeps a viewer from editing while the file is opened again', async () => {
    const server = await serve(['A'], CHANGES)
    const grace = await server.enter()
    server.access.permission = 'view'
    const viewer = await server.enter()
    const editable: string[][] = []
    onTestFinished(
      watch(
        () => viewer.state.hostRestrictions.readOnly,
        (readOnly) => {
          // Leaving the room lets go of the tab for no longer than the same task.
          if (!readOnly) queueMicrotask(() => editable.push(names(viewer.graph)))
        },
        { flush: 'post' }
      )
    )
    await server.saveElsewhere(await withCard(server.latest().bytes, 'From outside'))
    rename(grace, 'A', 'A2')
    await grace.saveFigFile()
    await kickSyncEngine()
    await until(() => viewer.state.roomKeepsEdits && !!card(viewer, 'From outside'), 5000)
    await until(() => !!card(viewer, 'A2'), 3000)
    expect(editable).toEqual([])
  })

  test('goes on in the room until it can open the file someone stored outside it', async () => {
    const server = await serve(['A'], CHANGES)
    const grace = await server.enter()
    const ada = await server.enter()
    server.access.downloads = false
    await server.saveElsewhere(await withCard(server.latest().bytes, 'From outside'))
    rename(grace, 'A', 'A2')
    const saver = [grace, ada].find(isSaver)
    await until(() => saver?.hasUnsavedChanges() === true)
    await saver?.saveFigFile()
    await kickSyncEngine()
    await until(() => ![grace, ada].some(isSaver), 3000)
    rename(ada, 'A2', 'A3')
    await until(() => !!card(grace, 'A3'))
    expect(names(grace.graph)).toEqual(['A3'])
    server.access.downloads = true
    await until(
      () =>
        [grace, ada].every(
          (store) =>
            store.state.roomKeepsEdits && isEqual(names(store.graph), ['A3', 'From outside'])
        ),
      6000
    )
  })

  test('keeps its edits when another tab of this device writes the copy that is stored', async () => {
    const server = await serve(['A', 'B'], CHANGES)
    const grace = await server.enter()
    const before = server.latest().bytes
    const binding = grace.getStorageBinding()
    if (!binding) throw new Error('Expected a stored document')
    await kickSyncEngine()
    // Nothing is uploaded before both have written the copy.
    const reconnect = goOffline()
    onTestFinished(reconnect)
    rename(grace, 'B', 'B2')
    await until(() => grace.hasUnsavedChanges())
    // To the last, as one more save after the other tab's would bring the edit back.
    while (grace.hasUnsavedChanges()) {
      await grace.saveFigFile()
      await pause(50)
    }
    await persistStorageCanvasLocally({
      ...storageLocationOf(binding),
      canvasId: server.documentId,
      name: 'Design',
      figBytes: before,
      savedBy: {}
    })
    reconnect()
    await kickSyncEngine()
    await until(() => server.revisions.length > 1, 2000)
    const ada = await server.enter()
    await until(() => !!card(ada, 'B2'), 3000)
    await saveRoom([grace, ada])
    expect(await storedNames(server.latest().bytes)).toEqual(['A', 'B2'])
  })
})

describe('a document too large for a room of its layers', () => {
  const large = Array.from({ length: 120 }, (_, index) => `${index} ${'x'.repeat(100_000)}`)

  test('gets a room of changes instead of filling one', async () => {
    const server = await serve([...large, 'A'])
    const grace = await server.enter()
    expect(server.room).toEqual({ epoch: 1, format: 'changes' })
    const ada = await server.enter()
    rename(grace, 'A', 'A2')
    await until(() => !!card(ada, 'A2'), 2000)
    expect(held(ada)).toBeGreaterThan(0)
    expect(held(ada)).toBeLessThan(10)
  })

  test('moves to one when the relay turns it away, with its edits', async () => {
    const few = Array.from({ length: 30 }, (_, index) => `${index} ${'x'.repeat(10_000)}`)
    const server = await serve([...few, 'A'], { maximumRoomBytes: 200_000 })
    const store = await server.open()
    await startCloudRoom(store)
    rename(store, 'A', 'A2')
    await until(() => cloudRoomsTooLarge.value.has(store), 2000)
    await kickSyncEngine()
    await until(() => store.state.roomKeepsEdits, 3000)
    expect(server.room.format).toBe('changes')
    expect(cloudRoomsRefused.value.has(store)).toBe(false)
    expect(card(store, 'A2')).toBeDefined()
    const ada = await server.enter()
    expect(card(ada, 'A2')).toBeDefined()
  })

  test('stays out of live editing on a server without such rooms, saving as before', async () => {
    const few = Array.from({ length: 30 }, (_, index) => `${index} ${'x'.repeat(10_000)}`)
    const server = await serve([...few, 'A'], { maximumRoomBytes: 200_000, changesRooms: false })
    const store = await server.open()
    await startCloudRoom(store)
    rename(store, 'A', 'A2')
    await until(() => cloudRoomsTooLarge.value.has(store), 2000)
    await until(() => server.revisions.length > 1 && !store.hasUnsavedChanges(), 3000)
    await until(() => syncUIState.value === 'idle')
    expect(await storedNames(server.latest().bytes)).toContain('A2')
    expect(isSaver(store)).toBe(true)
    expect(roomForStore(store)).toBeUndefined()
  })
})
