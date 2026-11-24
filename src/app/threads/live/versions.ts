import { MINUTE_MS } from '@open-pencil/std/timing'
import type { ThreadRecord } from '@open-pencil/threads/protocol'

import { useCollabIdentity } from '@/app/collab/identity'
import type { EditorStore } from '@/app/editor/active-store'
import { toast } from '@/app/shell/ui'
import type { MockThread } from '@/app/threads/mock/store'

import { isCloudDocument, saveVersionBeforeRun, threadsRunIn } from './access'
import { threadsDocumentId } from './identity'
import { roomAccountName } from './notices'
import { openThreadsRoom, type ThreadsRoom } from './room'

/*
 * Threads and the design's version history in Cloud (06 §2.4, 03 §2.9): a version restored shows
 * in every conversation, and a large run starts from a version it can go back to.
 */

/** A run on this many anchors or more is a large one. */
const LARGE_RUN_ANCHORS = 5
/** A thread run again this soon after its last version needs no new one. */
const SAVE_AGAIN_AFTER_MS = 10 * MINUTE_MS
/** Cloud's longest version name. */
const VERSION_NAME_MAX = 100

/** When each thread last had a version saved before its run, on this page. */
const savedAt = new Map<string, number>()

/** What a version is called in a conversation: its name, or when it was saved. */
function versionLabel(version: { name: string | null; createdAt: string }): string {
  if (version.name) return version.name
  const when = new Date(version.createdAt).toLocaleString('ja-JP', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })
  return `${when} の自動保存`
}

/**
 * Notes a version this person restored in the document's threads (06 §2.4), once: each
 * conversation shows it where it happened, and each agent hears of it before its next message.
 */
export function recordThreadsRestore(
  store: EditorStore,
  version: { id: string; name: string | null; createdAt: string }
): void {
  const documentId = threadsDocumentId(store)
  if (!documentId || !threadsRunIn(store)) return
  openThreadsRoom(documentId).addRestore({
    versionId: version.id,
    versionName: versionLabel(version),
    by: roomAccountName() ?? useCollabIdentity().name.value,
    at: new Date().toISOString()
  })
}

/**
 * Saves a version of a Cloud document before a large run starts (03 §2.9, FR-H07): one on many
 * layers, or the orchestrator's. Named "{agent}: {thread} の前". A version that could not be saved
 * holds nothing back; the run goes on, and says so.
 */
export async function versionBeforeLargeRun(
  store: EditorStore,
  room: ThreadsRoom,
  run: {
    threadId: string
    agent: { name: string; orchestrates: boolean }
    title: string
    anchors: readonly string[]
  }
): Promise<void> {
  const { threadId, title, anchors } = run
  if (!isCloudDocument(store) || !room.config().versionBeforeLargeRuns) return
  if (anchors.length < LARGE_RUN_ANCHORS && !run.agent.orchestrates) return
  const last = savedAt.get(threadId)
  if (last !== undefined && Date.now() - last < SAVE_AGAIN_AFTER_MS) return
  savedAt.set(threadId, Date.now())
  const name = `${run.agent.name}: ${title} の前`
  const kept = name.length > VERSION_NAME_MAX ? `${name.slice(0, VERSION_NAME_MAX - 3)}の前` : name
  try {
    await saveVersionBeforeRun(store, kept)
  } catch (error) {
    console.warn('[threads] could not save a version before the run:', error)
    toast.warning('実行の前に版を保存できませんでした。このまま実行します')
  }
}

/** The same, for a message this person sends into `thread`, sent before or not yet. */
export function versionBeforeSending(
  store: EditorStore,
  room: ThreadsRoom,
  record: ThreadRecord | null,
  thread: MockThread
): Promise<void> {
  return versionBeforeLargeRun(store, room, {
    threadId: thread.id,
    agent: (record && room.agent(record.agent)) ??
      room.agents().find((agent) => agent.name === thread.agent.name) ?? {
        name: thread.agent.name,
        orchestrates: false
      },
    title: record?.title ?? thread.title,
    anchors: record?.anchors ?? (thread.anchorNodeId ? [thread.anchorNodeId] : [])
  })
}
