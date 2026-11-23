import { readAgentSession } from '@/app/automation/agents'
import type { AutomationTarget } from '@/app/automation/bridge/target'
import { isAutomationUndoLabel } from '@/app/automation/execution/editor'
import { stepOwner, stepOwnerOf } from '@/app/automation/execution/owners'
import { recentFiles } from '@/app/recent-files'
import { readAutomationSettings, updateAutomationSettings } from '@/app/settings/automation'
import { switchTab } from '@/app/tabs'

export async function handleActivateDocument(
  target: AutomationTarget,
  _args: unknown
): Promise<unknown> {
  switchTab(target.documentId)
  if (target.store.state.currentPageId !== target.pageId) {
    await target.store.switchPage(target.pageId)
  }
  return { ok: true, result: { activated: true } }
}

type HistoryDirection = 'undo' | 'redo'

// The history is shared with the person in the editor, so automation steps back only
// through its own changes, and only while they are on top. A path being edited or drawn records
// its last change when undo runs, which would put the person's change on top, so it waits.
function stepHistory(target: AutomationTarget, direction: HistoryDirection, owner?: string) {
  const store = target.store
  if (store.state.nodeEditState) {
    throw new Error('The document is in vector edit mode; finish editing in the app first')
  }
  if (store.state.penState) {
    throw new Error('A path is being drawn with the pen; finish it in the app first')
  }
  const available = direction === 'undo' ? store.undo.canUndo : store.undo.canRedo
  if (!available) return { applied: false, label: null }
  const label = direction === 'undo' ? store.undo.undoLabel : store.undo.redoLabel
  if (!isAutomationUndoLabel(label)) {
    const change = direction === 'undo' ? 'last change' : 'last undone change'
    throw new Error(
      `The ${change}${label ? ` ("${label}")` : ''} was made in the editor, not through automation; ${direction} it there`
    )
  }
  // An agent steps back only through its own steps (03 §1.4): not another agent's, even on top.
  const entry = direction === 'undo' ? store.undo.peekUndo() : store.undo.peekRedo()
  if (owner && stepOwner(entry) !== owner) {
    const change = direction === 'undo' ? 'last change' : 'last undone change'
    throw new Error(
      `The ${change}${label ? ` ("${label}")` : ''} was made by another agent; only its own changes can be ${direction === 'undo' ? 'undone' : 'redone'} here`
    )
  }
  // The step on top is this agent's, checked above: take it, not a person's below it.
  if (direction === 'undo') store.undoAction({ exact: true })
  else store.redoAction({ exact: true })
  return { applied: true, label }
}

/** The calling session's key, when the call comes from an agent's MCP session. */
function callerOf(args: unknown): string | undefined {
  const agent = typeof args === 'object' && args !== null ? Reflect.get(args, 'agent') : undefined
  const session = readAgentSession(agent)
  return session ? stepOwnerOf(session) : undefined
}

export async function handleUndo(target: AutomationTarget, args: unknown): Promise<unknown> {
  return { ok: true, result: stepHistory(target, 'undo', callerOf(args)) }
}

export async function handleRedo(target: AutomationTarget, args: unknown): Promise<unknown> {
  return { ok: true, result: stepHistory(target, 'redo', callerOf(args)) }
}

export function handleGetSettings(): unknown {
  return { ok: true, result: { settings: readAutomationSettings() } }
}

/** Local design files from the recent files list, newest first, within the user's limit. */
export function handleListRecentFiles(): unknown {
  const files = recentFiles.value.flatMap((document) =>
    document.kind === 'local'
      ? [{ path: document.path, name: document.name, updated_at: document.updatedAt }]
      : []
  )
  return { ok: true, result: { files } }
}

export function handleUpdateSettings(args: unknown): unknown {
  const settings = (args as { settings?: unknown } | undefined)?.settings
  return { ok: true, result: { settings: updateAutomationSettings(settings ?? {}) } }
}
