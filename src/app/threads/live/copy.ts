import { watchEffect } from 'vue'

import { randomHex } from '@open-pencil/std/random'
import type { ThreadRecord } from '@open-pencil/threads/protocol'

import type { EditorStore } from '@/app/editor/active-store'
import { getTabsSnapshot } from '@/app/tabs'

import { threadsRunIn } from './access'
import {
  importThreadsSnapshot,
  readThreadsSnapshot,
  snapshotOf,
  type ThreadsSnapshot
} from './file'
import {
  copiedThreadsId,
  giveCopyThreadsId,
  settleCopiedThreadsId,
  threadsDocumentId
} from './identity'
import { COPIED_REASON } from './labels'
import { openThreadsRoom } from './room'

/*
 * A Cloud document copied with its threads, or without them (06 §2.5): the copy's threads are
 * its own from the start. They get a threads ID of their own, and each thread a new ID, so the
 * copy and its source never share a room on this machine, the Companion's records, or a CLI
 * session; the copy's runs go on from the transcripts, as on another machine.
 */

const THREAD_ID = /t_[0-9a-f]{16}/g

/** The snapshot with every thread, and each CLI session it names, under a new ID. */
function renamed(snapshot: ThreadsSnapshot): ThreadsSnapshot | null {
  const threads = new Map(snapshot.threads.map((thread) => [thread.id, `t_${randomHex(8)}`]))
  const sessions = snapshot.threads.flatMap((thread) =>
    thread.sessions.claude ? [[thread.sessions.claude.id, crypto.randomUUID()] as const] : []
  )
  let json = JSON.stringify(snapshot).replace(THREAD_ID, (id) => threads.get(id) ?? id)
  for (const [from, to] of sessions) json = json.replaceAll(from, to)
  return readThreadsSnapshot(JSON.parse(json))
}

/** A copied thread: no machine runs it, and one that was going stopped with the copy. */
function stopped(record: ThreadRecord, at: string): ThreadRecord {
  const { runner: _runner, takenOver: _takenOver, endState: _endState, ...rest } = record
  const going = record.state === 'active' || record.state === 'awaitingInput'
  return going ? { ...rest, state: 'error', stateReason: COPIED_REASON, updatedAt: at } : rest
}

/** What the copy starts with: the threads, or only the agents and the rules for them. */
export function copiedSnapshot(
  snapshot: ThreadsSnapshot,
  withThreads: boolean
): ThreadsSnapshot | null {
  if (!withThreads)
    return { v: 1, threads: [], lines: {}, agents: snapshot.agents, templates: snapshot.templates }
  const next = renamed(snapshot)
  if (!next) return null
  const at = new Date().toISOString()
  // Their runs stay with the source: what they changed is the source's to take back.
  return { ...next, threads: next.threads.map((thread) => stopped(thread, at)), runs: [] }
}

let settling: (() => void) | null = null

/** Until each copy's file names its own threads ID, writes it there once the copy is open. */
function settleCopies() {
  settling ??= watchEffect(() => {
    for (const { store } of getTabsSnapshot())
      if (copiedThreadsId(store) && threadsRunIn(store)) settleCopiedThreadsId(store)
  })
}

/**
 * Gives `copyId`, a Cloud document just copied from `source`, threads of its own before it opens:
 * a copy of the source's (`withThreads`), or its agents and rules only. They wait on this machine
 * and go up to the copy's room when it opens.
 */
export async function copyThreads(
  source: EditorStore,
  copyId: string,
  withThreads: boolean
): Promise<void> {
  const from = threadsDocumentId(source)
  // A document that never had threads gives its copy none to keep apart.
  if (!from) return
  const to = `d_${randomHex(8)}`
  giveCopyThreadsId(copyId, to)
  settleCopies()
  const original = openThreadsRoom(from)
  await original.ready
  if (withThreads) await original.linesReady()
  const copied = copiedSnapshot(snapshotOf(original), withThreads)
  const target = openThreadsRoom(to)
  await target.ready
  if (copied) importThreadsSnapshot(target, copied)
  target.putConfig(original.config())
  target.setHome(`cloud:${copyId}`)
}
