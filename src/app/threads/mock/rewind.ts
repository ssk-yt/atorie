/**
 * Undoing the last turn, as Claude Code's rewind does: the person's last message and every line
 * after it are removed from the conversation, the document changes those replies made are put
 * back, and the message (text and attachments) returns to the composer to be edited and sent
 * again. Only your own last turn can be undone, and only that one: undoing does not make the
 * turn before it undoable. In the app the agent's session resumes from the line before the turn,
 * so it forgets the turn too.
 */
import { compact } from 'es-toolkit'
import { reactive } from 'vue'

import { getActiveEditorStoreOrNull } from '@/app/editor/active-store'
import { threadsLive } from '@/app/threads/enabled'
import { forgetSending, sendLive } from '@/app/threads/live/session'

import {
  AGENTS,
  mockUI,
  type MockChange,
  type MockLayerRef,
  type MockLine,
  type MockThread
} from './store'

/** You, in the mock. */
export const ME = 'sskyt'

/** Threads whose last turn was just undone, until something new is sent there. */
const undoneOnce = reactive(new Set<string>())

/** Whether a line is a person's own message, which is where a turn starts. */
function isHumanMessage(line: MockLine) {
  return line.role === 'user' && !line.fromThread && !(line.author in AGENTS)
}

/** The lines of the last turn: from the last person's message to the end. */
export function lastTurn(thread: MockThread): MockLine[] {
  const start = thread.lines.findLastIndex(isHumanMessage)
  return start === -1 ? [] : thread.lines.slice(start)
}

/**
 * Undo sits under the last reply, when the last turn is yours (someone else's turn is theirs to
 * undo) and no turn was just undone here.
 */
export function canUndoTurn(thread: MockThread, line: MockLine) {
  if (undoneOnce.has(thread.id)) return false
  const turn = lastTurn(thread)
  const lastReply = thread.lines.findLast((l) => l.role === 'assistant')
  return turn.length > 1 && turn[0].author === ME && lastReply === line
}

/**
 * Tools that reach outside the thread: comments others may already have read, and messages or
 * threads other agents may already have acted on. A turn that used one cannot be undone.
 */
const OUTWARD_TOOLS = new Set([
  'add_comment',
  'reply_to_comment',
  'resolve_comment',
  'post_to_thread',
  'start_thread'
])

/** What the last turn sent outside the thread, if anything; such a turn cannot be undone. */
export function turnReachedOut(thread: MockThread): string[] {
  return lastTurn(thread).flatMap((line) =>
    (line.tools ?? []).filter((t) => OUTWARD_TOOLS.has(t.name)).map((t) => t.name)
  )
}

/** Changes in the last turn that someone made again since. */
export function turnConflicts(thread: MockThread): MockChange[] {
  const runIds = new Set(compact(lastTurn(thread).map((l) => l.runId)))
  return (thread.runs ?? [])
    .filter((r) => runIds.has(r.id))
    .flatMap((r) => r.changes.filter((c) => c.changedSince))
}

export function undoTurn(thread: MockThread, which: 'all' | 'clean') {
  if (turnReachedOut(thread).length) return
  const turn = lastTurn(thread)
  const message = turn[0]
  if (!message) return
  const runIds = new Set(compact(turn.map((l) => l.runId)))
  for (const run of thread.runs ?? []) {
    if (!runIds.has(run.id)) continue
    run.undone = true
    for (const change of run.changes)
      if (which === 'all' || !change.changedSince) change.reverted = true
  }
  thread.lines = thread.lines.slice(0, thread.lines.length - turn.length)
  mockUI.drafts.set(thread.id, {
    text: message.text ?? '',
    attachments: [...(message.attachments ?? [])],
    comments: [...(message.comments ?? [])],
    excludedLayers: []
  })
  // The layers it was about become the selection again, so they go with it when resent.
  const store = getActiveEditorStoreOrNull()
  const ids = (message.layers ?? []).map((l) => l.id).filter((id) => id && store?.graph.getNode(id))
  if (store && ids.length) store.select(ids)
  undoneOnce.add(thread.id)
}

/** Sending a message with what goes with it: it joins the conversation, and can be undone. */
export function send(thread: MockThread, author: string, layers: MockLayerRef[]) {
  const draft = mockUI.drafts.get(thread.id)
  if (!draft || (!draft.text.trim() && draft.attachments.length === 0)) return
  undoneOnce.delete(thread.id)
  const store = getActiveEditorStoreOrNull()
  if (threadsLive && store) {
    // The Companion runs it; the transcript brings the message back once it is written.
    const text = draft.text.trim()
    mockUI.drafts.delete(thread.id)
    const attached = { attachments: draft.attachments, comments: draft.comments }
    // Shown at once, until the transcript has it (`sendLive`).
    thread.lines.push({ role: 'user', author, text, layers, ...attached })
    thread.state = 'active'
    sendLive(store, thread, author, text, layers, attached).catch((error: unknown) => {
      forgetSending(thread.id)
      thread.state = 'error'
      thread.stateDetail = error instanceof Error ? error.message : String(error)
    })
    return
  }
  thread.lines.push({
    role: 'user',
    author,
    text: draft.text.trim(),
    attachments: draft.attachments,
    comments: draft.comments,
    layers
  })
  mockUI.drafts.delete(thread.id)
}

export function forgetUndo(threadId: string) {
  undoneOnce.delete(threadId)
}
