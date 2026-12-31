import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, test } from 'bun:test'

import * as Y from 'yjs'

import type { RunRecord, ThreadRecord } from '@open-pencil/threads/protocol'

import { roomForStore } from '@/app/collab/rooms'
import { createTab } from '@/app/tabs'
import { tellThreadsAboutCloud } from '@/app/threads/live/access'
import {
  designMark,
  designReached,
  lastRunOnItsWay,
  waitForDesign
} from '@/app/threads/live/design-arrival'
import { ensureThreadsDocumentId, threadsDocumentId } from '@/app/threads/live/identity'
import { openThreadsRoom, threadsRoom } from '@/app/threads/live/room'
import { waitingLines } from '@/app/threads/live/waiting'
import { sendOrWait, sendWaitingNow } from '@/app/threads/live/waiting-send'
import { mockUI, newThread } from '@/app/threads/mock/store'

import {
  cloudRoomId,
  openedTwice,
  openRoom,
  runCleanups,
  startRelay,
  until
} from '#tests/helpers/collab/cloud'

const THREAD = 't_0123456789abcdef'
let documentId = ''
let cloud = true

beforeEach(() => {
  documentId = crypto.randomUUID()
  cloud = true
  // Only where a document is kept matters here.
  tellThreadsAboutCloud({
    isCloudBinding: () => cloud,
    viewsCloudDocument: () => false
  })
})
afterEach(runCleanups)

function run(id: string, fields: Partial<RunRecord> = {}): RunRecord {
  return {
    id,
    threadId: THREAD,
    seq: 1,
    trigger: 'user',
    startedBy: 'mika',
    startedAt: '2026-12-31T00:00:00.000Z',
    result: 'success',
    changes: { count: 1, steps: 1, keptBy: 'mika' },
    outbound: [],
    ...fields
  }
}

/** The same document on two machines, in step, and its threads as this one has them. */
async function twoMachines() {
  const relay = await startRelay()
  const [there, here] = await openedTwice()
  const threadsId = ensureThreadsDocumentId(there)
  openRoom(relay, there, { documentId, name: 'Mika' })
  await until(() => roomForStore(there)?.roomHasDocument() ?? false)
  openRoom(relay, here, { documentId, name: 'You' })
  await until(() => here.graph.rootId === there.graph.rootId)
  await until(() => here.graph.getNode(there.state.currentPageId) !== undefined)
  await until(() => threadsDocumentId(here) === threadsId)
  const threads = threadsRoom('d_0123456789abcdef', new Y.Doc(), Promise.resolve())
  await threads.ready
  /** An edit there, once its room has it and before it can have come here. */
  const editThere = async (edit: () => void) => {
    edit()
    await Promise.resolve()
    await Promise.resolve()
    return designMark(there)
  }
  return { there, here, threads, editThere }
}

test('a run’s record tells when its last edits, a deletion too, are here', async () => {
  const { there, here, threads, editThere } = await twoMachines()
  const card = there.graph.createNode('RECTANGLE', there.state.currentPageId, { name: 'New' })
  const added = await editThere(() => undefined)
  expect(added?.room).toBe(cloudRoomId(documentId))
  threads.putRun(run('r_00000001', { design: added }))
  expect(threads.run('r_00000001')?.design).toEqual(added)
  expect(lastRunOnItsWay(here, threads, THREAD)).toBe(true)
  await until(() => !lastRunOnItsWay(here, threads, THREAD))
  expect(here.graph.getNode(card.id)?.name).toBe('New')

  const removed = await editThere(() => there.graph.deleteNode(card.id))
  expect(designReached(here, removed)).toBe(false)
  await until(() => designReached(here, removed))
  expect(here.graph.getNode(card.id)).toBeUndefined()
})

test('a run cut off without a record goes by the server’s answer', async () => {
  const { here, threads } = await twoMachines()
  // An older app's record tells of changes, not how many.
  threads.putRun(run('r_00000002'))
  const wait = waitForDesign(here, threads, THREAD, 'r_00000002')
  expect(wait.arrived()).toBe(false)
  await until(() => wait.arrived())
  const lost = waitForDesign(here, threads, THREAD, 'r_00000003')
  expect(lost.arrived()).toBe(false)
  expect(lost.overdue()).toBe(false)
  // The person goes on without it, and is not asked again.
  lost.waive()
  expect(lost.arrived()).toBe(true)
  expect(waitForDesign(here, threads, THREAD, 'r_00000003').arrived()).toBe(true)
  lost.stop()
})

test('nothing waits for changes that cannot come', async () => {
  const { here, threads } = await twoMachines()
  const mark = { room: cloudRoomId(documentId), client: '1', edits: 3 }
  expect(designReached(here, mark)).toBe(false)
  // A restored version began another room; a run that changed nothing has nothing to send.
  expect(designReached(here, { ...mark, room: `cloud:${documentId}:9` })).toBe(true)
  threads.putRun(run('r_00000004', { changes: { count: 0, steps: 0, keptBy: 'mika' } }))
  expect(waitForDesign(here, threads, THREAD, 'r_00000004').arrived()).toBe(true)
  cloud = false
  expect(designReached(here, mark)).toBe(true)
  expect(designMark(here)).toBeUndefined()
})

test('a message behind a run elsewhere goes once its changes are here, or when told to', async () => {
  const { there, here, editThere } = await twoMachines()
  createTab(there)
  createTab(here)
  const threads = openThreadsRoom(ensureThreadsDocumentId(here))
  await threads.ready
  const thread = newThread(null, null)
  thread.id = THREAD
  const runner = { peer: 'elsewhere', user: 'mika', since: '2026-12-31T00:00:00.000Z' }
  const record: ThreadRecord = {
    id: thread.id,
    agent: 'a_00000001',
    agentName: 'designer',
    anchors: [],
    title: 'Screens',
    state: 'active',
    origin: { kind: 'user', by: 'mika' },
    cli: 'claude',
    settings: {},
    sessions: {},
    createdBy: 'mika',
    createdAt: '2026-12-31T00:00:00.000Z',
    updatedAt: '2026-12-31T00:00:00.000Z'
  }
  const line = () => waitingLines.get(thread.id)
  const write = (text: string) => {
    mockUI.drafts.set(thread.id, { text, attachments: [], comments: [], excludedLayers: [] })
    sendOrWait(here, thread, { author: 'you', layers: [] })
  }
  const startThere = async (id: string) => {
    threads.putThread({ ...record, runner: { ...runner, run: id } })
    thread.state = 'active'
    thread.runner = { user: 'mika', mine: false }
    write('go on')
    // Long enough for the page to see whose run it is.
    await Bun.sleep(700)
    expect(line()?.messages).toHaveLength(1)
    expect(line()?.behind).toBeFalsy()
  }
  /** The threads' room tells of the end; `ahead` edits more than the design's has brought. */
  const endThere = (id: string, design: RunRecord['design'], ahead: number) => {
    threads.putThread({ ...record, state: 'complete' })
    thread.state = 'complete'
    thread.runner = undefined
    const mark = design && { ...design, edits: design.edits + ahead }
    threads.putRun(run(id, { seq: Number(id.slice(-1)), design: mark }))
  }
  const page = there.state.currentPageId
  const rename = (name: string) => () => {
    there.graph.createNode('RECTANGLE', page, { name })
  }

  await startThere('r_00000011')
  endThere('r_00000011', await editThere(rename('One')), 1)
  await until(() => line()?.behind === true)
  await Bun.sleep(700)
  expect(line()?.messages).toHaveLength(1)
  await editThere(rename('Two'))
  await until(() => !line())

  await startThere('r_00000012')
  endThere('r_00000012', await editThere(rename('Three')), 9)
  await until(() => line()?.behind === true)
  sendWaitingNow(here, thread, line()?.messages[0].id ?? 0)
  await until(() => !line())
  // Told once, the page does not ask again about that run.
  expect(lastRunOnItsWay(here, threads, thread.id)).toBe(false)
}, 15_000)
