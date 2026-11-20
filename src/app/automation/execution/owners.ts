import type { UndoEntry } from '@open-pencil/scene-graph/undo'

import type { AgentSession } from '@/app/automation/agents'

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
