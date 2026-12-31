import type { FigmaAPI } from '@open-pencil/core/figma-api'
import { ALL_TOOLS, registerComponentCatalog, isToolExposed } from '@open-pencil/core/tools'
import type { JSONObject } from '@open-pencil/std/json'

import { agentReplyRun } from '@/app/ai/reply/run'
import { runEditorTool, type ReplyCall } from '@/app/ai/tools/runner'
import {
  agentFinished,
  agentStarted,
  readAgentSession,
  sessionAgentId,
  touchedNodeIds,
  withSubagent,
  type AgentSession
} from '@/app/automation/agents'
import { limitToSelection } from '@/app/automation/bridge/selection-scope'
import type { AutomationTarget } from '@/app/automation/bridge/target'
import { stepOwnerOf } from '@/app/automation/execution/owners'
import { listenToThreadDrafts, settleThreadDraft } from '@/app/automation/thread-drafts'
import { prepareCodeLayerCall, withCodeLayerNotes } from '@/app/code-layers/tools'
import { holdAgentEdit, playAgentEdit } from '@/app/editor/edit-playback'
import { withAgentGeoEdits } from '@/app/editor/geo-replay'
import { withOpenIsland } from '@/app/editor/isles/tools'
import { useLibraryService } from '@/app/libraries'
import { moveThreadChatPage } from '@/app/threads/live/documents'
import { noteThreadToolCall } from '@/app/threads/live/runs'
import {
  answerThreadTool,
  THREAD_TOOLS,
  threadOfChat,
  withThreadAuthor
} from '@/app/threads/live/tools'

listenToThreadDrafts()

type FigmaFactory = (
  store: AutomationTarget['store'],
  pageId?: string,
  signal?: AbortSignal
) => FigmaAPI

export function createAutomationToolHandler(makeFigma: FigmaFactory) {
  return async function handleTool(
    target: AutomationTarget,
    args: unknown,
    signal?: AbortSignal
  ): Promise<unknown> {
    const toolName = (args as { name?: string }).name
    const requestedArgs = (args as { args?: Record<string, unknown> }).args ?? {}
    if (!toolName) throw new Error('Missing "name" in args')
    // An MCP server that shares only the selection marks its calls, and they stay inside it.
    const toolArgs =
      (args as { scope?: unknown }).scope === 'selection'
        ? limitToSelection(target.store, toolName, requestedArgs)
        : requestedArgs

    // A call from an MCP session shows as that session's agent, or for a call of a coding agent's
    // subagent as the subagent's, working where the call works.
    const read = readAgentSession((args as { agent?: unknown }).agent)
    const session = read && withSubagent(read)
    const reply = session ? agentStarted(target.store, session, target.pageId) : 0
    const response = await runTool(target, toolName, toolArgs, session, signal)
    if (session) {
      agentFinished(target.store, session, {
        reply,
        pageId: target.pageId,
        nodeIds: touchedNodeIds(target.store, toolArgs, response.result),
        edited: response.edited
      })
    }
    return { ok: true, result: response.result }
  }

  /**
   * An ACP chat's call during its reply belongs to the reply, as the built-in chat's calls do,
   * so the reply can revert it and the transcript marks it under the agent's own call id.
   */
  function replyOf(target: AutomationTarget, session: AgentSession | null): ReplyCall | null {
    if (session?.kind !== 'acp' || !session.call) return null
    const run = agentReplyRun(target.store, session.chat)
    return run ? { run, toolCallId: session.call } : null
  }

  async function runTool(
    target: AutomationTarget,
    toolName: string,
    toolArgs: Record<string, unknown>,
    session: AgentSession | null,
    signal?: AbortSignal
  ): Promise<{ result: unknown; edited: boolean }> {
    const def = ALL_TOOLS.find((t) => t.name === toolName && isToolExposed(t, 'mcp'))
    if (!def) throw new Error(`Unknown tool: ${toolName}`)
    // A thread's run that reaches outside the thread cannot be taken back (05 §6.1).
    if (session?.chat) noteThreadToolCall(session.chat, toolName)
    // A thread's agent acting on its own thread (fork), known by its chat: the app answers.
    if (session?.chat && THREAD_TOOLS.has(toolName))
      return { result: await answerThreadTool(session.chat, def, toolArgs), edited: false }
    const store = target.store
    // A code layer's code runs here before Core keeps it, or the app answers (fork, 03 §1.3).
    const prepared = await prepareCodeLayerCall(
      store,
      toolName,
      toolArgs,
      threadOfChat(session?.chat)
    )
    if (prepared.answered) return { result: prepared.result, edited: false }
    const libraryService = useLibraryService()
    libraryService.bindEditor(store)
    registerComponentCatalog(store.graph, libraryService)
    const figma = makeFigma(store, target.pageId, signal)
    // An agent's change to a logo frame replays on the canvas (fork).
    const agentId = session && sessionAgentId(store, session)
    const shown = { plays: false }
    const result = await withAgentGeoEdits(store.graph, prepared.args, () =>
      runEditorTool({
        store,
        figma,
        def,
        args: session?.chat
          ? withThreadAuthor(session.chat, toolName, prepared.args)
          : prepared.args,
        reply: replyOf(target, session),
        owner: session ? stepOwnerOf(session) : undefined,
        signal,
        display: agentId
          ? {
              begin: () => {
                settleThreadDraft(session.call)
                return holdAgentEdit(store)
              },
              edited: (change) => {
                shown.plays = playAgentEdit(store, change, agentId, session.call)
              }
            }
          : undefined
      })
    )
    if (def.mutates) {
      store.requestRender()
      // What the agent's cursor is seen making needs no pointing out.
      if (!shown.plays) store.flashNodes(extractNodeIds(result))
    }
    // `switch_page` moves a thread's agent, its later calls and its window, to that page (fork).
    if (session?.chat && figma.currentPageId !== target.pageId)
      moveThreadChatPage(session.chat, figma.currentPageId)
    const noted = withCodeLayerNotes(result, prepared.notes)
    return { result: withOpenIsland(store, target.pageId, toolName, noted), edited: def.mutates }
  }
}

function extractNodeIds(result: unknown): string[] {
  if (!result || typeof result !== 'object') return []
  const obj = result as JSONObject
  if (typeof obj.deleted === 'string') return []
  const ids: string[] = []
  if (typeof obj.id === 'string') ids.push(obj.id)
  if (Array.isArray(obj.results)) {
    for (const item of obj.results) {
      if (item && typeof item === 'object' && typeof (item as JSONObject).id === 'string')
        ids.push((item as JSONObject).id as string)
    }
  }
  return ids
}
