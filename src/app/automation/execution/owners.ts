import type { DocumentChange } from '@open-pencil/core'
import type { UndoEntry } from '@open-pencil/scene-graph/undo'

import type { AgentSession } from '@/app/automation/agents'
import type { EditorStore } from '@/app/editor/active-store'

/**
 * Who made each automation undo step: the session whose call recorded it (03 §1.4). An agent's
 * `undo` and `redo` step back only through its own steps, never another agent's or a person's.
 * Entries are kept weakly, so steps the history drops are forgotten with it.
 */
const owners = new WeakMap<UndoEntry, string>()

/**
 * The key a session's steps are kept under: the chat it works for, when it has one (an app chat,
 * or an OpenFigma thread, whose CLI may reconnect under a new session), else the session itself.
 */
export function stepOwnerOf(session: Pick<AgentSession, 'session' | 'chat'>): string {
  return session.chat ? `chat:${session.chat}` : `session:${session.session}`
}

export function markStepOwner(entry: UndoEntry, owner: string): void {
  owners.set(entry, owner)
}

export function stepOwner(entry: UndoEntry | undefined): string | undefined {
  return entry ? owners.get(entry) : undefined
}

/**
 * Whether an agent made the step, so a person's undo and redo pass over it (02 §2.8): the agent
 * takes it back itself, with its `undo` or its thread's undo of the turn.
 */
export function isAgentStep(entry: UndoEntry): boolean {
  return owners.has(entry)
}

type OwnedStepListener = (store: EditorStore, owner: string, change: DocumentChange) => void
const stepListeners = new Set<OwnedStepListener>()

/**
 * Calls `listener` with each edit a session's call recorded, once its step is in and while the
 * document's lock is still held, such as a thread keeping what its run changed (04 §1.4).
 */
export function onOwnedStep(listener: OwnedStepListener): () => void {
  stepListeners.add(listener)
  return () => stepListeners.delete(listener)
}

export function noteOwnedStep(store: EditorStore, owner: string, change: DocumentChange): void {
  for (const listener of stepListeners) listener(store, owner, change)
}
