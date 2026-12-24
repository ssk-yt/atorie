/**
 * Undoing the last turn, as Claude Code's rewind does: the person's last message and every line
 * after it are removed from the conversation, the document changes those replies made are put
 * back, and the message (text and attachments) returns to the composer to be edited and sent
 * again. Only your own last turn can be undone, and only that one: undoing does not make the
 * turn before it undoable. In the app the agent's session resumes from the line before the turn,
 * so it forgets the turn too.
 */
import { compact } from 'es-toolkit'
import { reactive, toRaw } from 'vue'

import { errorMessage } from '@open-pencil/std/errors'

import { getActiveEditorStoreOrNull, type EditorStore } from '@/app/editor/active-store'
import { toast } from '@/app/shell/ui'
import { threadsLive } from '@/app/threads/enabled'
import { noteSent } from '@/app/threads/live/sent'
import { forgetSending, sendLive } from '@/app/threads/live/session'
import { live } from '@/app/threads/live/state'
import { refusedAsBusy, refusedAsLocked } from '@/app/threads/live/takeover'
import {
  liveConflicts,
  liveExchange,
  liveExchangeSettled,
  liveMe,
  undoLive
} from '@/app/threads/live/undo'

import {
  AGENTS,
  mockUI,
  type MockChange,
  type MockDraft,
  type MockLayerRef,
  type MockLine,
  type MockThread
} from './store'

/** You, in the mock. */
export const ME = 'sskyt'

/** You: your name with the live threads, the mock's otherwise. */
const me = () => (threadsLive ? liveMe() : ME)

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
  // A run's end and record land a moment after its lines: until then, nothing is taken back.
  if (threadsLive && !liveExchangeSettled(thread)) return false
  const turn = lastTurn(thread)
  const lastReply = thread.lines.findLast((l) => l.role === 'assistant')
  return turn.length > 1 && turn[0].author === me() && lastReply === line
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
  if (threadsLive) return liveExchange(thread)?.outbound ?? []
  return lastTurn(thread).flatMap((line) =>
    (line.tools ?? []).filter((t) => OUTWARD_TOOLS.has(t.name)).map((t) => t.name)
  )
}

/** Changes in the last turn that someone made again since. */
export function turnConflicts(thread: MockThread): MockChange[] {
  if (threadsLive) return liveConflicts(thread.id)
  const runIds = new Set(compact(lastTurn(thread).map((l) => l.runId)))
  return (thread.runs ?? [])
    .filter((r) => runIds.has(r.id))
    .flatMap((r) => r.changes.filter((c) => c.changedSince))
}

/** How many places the last turn changed in the document, which undoing puts back. */
export function turnChangeCount(thread: MockThread): number {
  if (threadsLive) return liveExchange(thread)?.count ?? 0
  const runIds = new Set(lastTurn(thread).map((l) => l.runId))
  return (thread.runs ?? [])
    .filter((r) => runIds.has(r.id))
    .reduce((n, r) => n + r.changes.length, 0)
}

/** The live threads take the turn back for real; its message returns to the composer. */
async function undoLiveTurn(thread: MockThread, which: 'all' | 'clean') {
  try {
    const { draft, layers } = await undoLive(thread, which === 'all')
    mockUI.drafts.set(thread.id, draft)
    const store = getActiveEditorStoreOrNull()
    const ids = layers.filter((id) => store?.graph.getNode(id))
    if (store && ids.length) store.select(ids)
    undoneOnce.add(thread.id)
  } catch (error) {
    toast.error(errorMessage(error))
  }
}

export function undoTurn(thread: MockThread, which: 'all' | 'clean') {
  if (turnReachedOut(thread).length) return
  if (threadsLive) {
    void undoLiveTurn(thread, which)
    return
  }
  const turn = lastTurn(thread)
  const message = turn.at(0)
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

/** How long the pill saying another machine runs the thread stays (05 §9.2). */
const REFUSAL_MS = 3500

/**
 * Says over the conversation that another machine runs the thread, so the message waits in the
 * composer (05 §9.2); pressing again shows it again.
 */
export function refuseAsLocked(threadId: string) {
  const at = Date.now()
  mockUI.lockRefused = { threadId, at }
  setTimeout(() => {
    if (mockUI.lockRefused?.at === at) mockUI.lockRefused = null
  }, REFUSAL_MS)
}

/** The message returns to the composer, before anything written there since. */
export function returnDraft(threadId: string, draft: MockDraft) {
  const since = mockUI.drafts.get(threadId)
  if (!since?.text && !since?.attachments.length && !since?.comments.length) {
    mockUI.drafts.set(threadId, draft)
    return
  }
  mockUI.drafts.set(threadId, {
    text: compact([draft.text, since.text]).join('\n'),
    attachments: [...draft.attachments, ...since.attachments],
    comments: [...draft.comments, ...since.comments],
    excludedLayers: draft.excludedLayers
  })
}

/** The layers a message was about are selected again, unless they still are. */
export function reselect(layers: MockLayerRef[]) {
  const store = getActiveEditorStoreOrNull()
  const ids = layers.map((layer) => layer.id).filter((id) => store?.graph.getNode(id))
  if (store && ids.some((id) => !store.state.selectedIds.has(id))) store.select(ids)
}

/** How a message goes that is not simply the composer's (`waiting-send.ts`). */
interface SendOptions {
  /** What to send instead of what the composer holds, which stays. */
  draft?: MockDraft
  /** The thread's document, when it may not be the one in front. */
  store?: EditorStore
  /** Hears why the message did not go; true when it took the message, else the composer gets it. */
  refused?: (error: unknown) => boolean
}

/** Sending a message with what goes with it: it joins the conversation, and can be undone. */
export function send(
  thread: MockThread,
  author: string,
  layers: MockLayerRef[],
  options: SendOptions = {}
) {
  const draft = options.draft ?? mockUI.drafts.get(thread.id)
  if (!draft || (!draft.text.trim() && draft.attachments.length === 0)) return
  const undone = undoneOnce.delete(thread.id)
  const store = options.store ?? getActiveEditorStoreOrNull()
  if (threadsLive && store) {
    // The Companion runs it; the transcript brings the message back once it is written.
    const text = draft.text.trim()
    if (!options.draft) mockUI.drafts.delete(thread.id)
    const attached = { attachments: draft.attachments, comments: draft.comments }
    // Shown at once, until the transcript has it (`sendLive`).
    const shown: MockLine = { role: 'user', author, text, layers, ...attached }
    const before = thread.state
    thread.lines.push(shown)
    thread.state = 'active'
    const choices = live.choices.get(thread.id)
    const takeOff = () => {
      thread.lines = thread.lines.filter((line) => toRaw(line) !== shown)
      thread.state = before
    }
    const unsend = () => {
      takeOff()
      returnDraft(thread.id, draft)
    }
    const abort = new AbortController()
    const accepted = sendLive(store, thread, author, text, layers, attached, abort.signal).catch(
      (error: unknown) => {
        // Taken back on its way (`stopThread`), which put it in the composer already.
        if (abort.signal.aborted) return null
        forgetSending(thread.id)
        if (options.refused?.(error)) {
          takeOff()
          return null
        }
        if (refusedAsLocked(error)) {
          // Another machine took it first: the message goes back to the composer, unsent.
          unsend()
          refuseAsLocked(thread.id)
          return null
        }
        if (refusedAsBusy(error)) {
          unsend()
          toast.info('エージェントが動いている間は送れないので、指示を入力欄に戻しました')
          return null
        }
        // Never lost: left in the conversation it would go with the next change to the threads.
        unsend()
        toast.error(`送れなかったので、指示を入力欄に戻しました: ${errorMessage(error)}`)
        return null
      }
    )
    noteSent(thread.id, {
      store,
      author,
      abort,
      accepted,
      putBack() {
        unsend()
        reselect(layers)
        if (undone) undoneOnce.add(thread.id)
        // What was chosen for it goes with it again, unless chosen anew.
        void (async () => {
          await accepted
          if (choices && !live.choices.has(thread.id)) live.choices.set(thread.id, choices)
        })()
      }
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
