import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'

import { RPC_ERROR, RPCError } from '#threads/protocol/errors'
import {
  agentDefSchema,
  commentsReadResultSchema,
  layersReadResultSchema,
  threadRecordSchema,
  transcriptLineSchema,
  type AgentDef,
  type ModelOption,
  type OutgoingMessage,
  type PermissionMode,
  type RunSettings,
  type ThreadClearable,
  type ThreadNotification,
  type ThreadPatch,
  type ThreadRecord,
  type ThreadsCreateParams,
  type ThreadsSendParams
} from '#threads/protocol/schema'
import type {
  PermissionDecision,
  Runner,
  RunHandle,
  RunResult,
  RunUsage,
  SessionEntry
} from '#threads/runners/types'
import * as v from 'valibot'

import { composeMessage, type AttachmentSource } from './attachments'
import { offloadEntry, restoreEntry, type BlobStore } from './blobs'
import { claudeSessionId, mcpChatId, newRunId } from './ids'
import { chainTip, noticeLine, sessionEntries, shareableLines } from './lines'
import { pickEffort, pickModel } from './models'
import {
  ALWAYS_ASK,
  decide,
  denialMessage,
  OPENPENCIL_PREFIX,
  permissionRequests,
  type PermissionAnswer
} from './permissions'

/** The state reason while a run waits on a permission box; the app words it (05 §4.7). */
export const PERMISSION_REASON_PREFIX = 'permission: '
/** Layer ID fields of tool inputs, for the outline of what the agent works on (05 §4.3). */
const NODE_ID_FIELDS = ['id', 'ids', 'node_id', 'node_ids', 'parent_id', 'nodeId', 'nodeIds']

/** Where this machine's app answers `data.*` for a document. */
export interface DocumentChannel {
  request(method: string, params: unknown): Promise<unknown>
}

export interface ThreadServiceOptions {
  runner: Runner
  /** The tab that writes a document's shared data (03 §2.1), or null when none is open. */
  channel(documentId: string): DocumentChannel | null
  /** Sends a notification to every connected tab. */
  broadcast(notification: ThreadNotification): void
  /** Root of the threads' working folders. */
  workRoot: string
  /** The OpenPencil MCP server the agents edit through, or null when there is none. */
  mcp: { url: string; token: string | null } | null
  /** Who this machine is, as the lock names it. */
  peer: { peer: string; user: string }
  /** The OpenPencil tools that only read (the MCP server's `readOnlyHint`), or null if unknown. */
  readOnlyTools?: () => Promise<ReadonlySet<string> | null>
  /** How long a permission box waits; 60 seconds unless a test shortens it. */
  permissionTimeoutMs?: number
}

type ActiveRun = { runId: string; handle: RunHandle }

function nodeIdsOf(input: unknown): string[] {
  if (typeof input !== 'object' || input === null) return []
  const ids: string[] = []
  for (const field of NODE_ID_FIELDS) {
    const value: unknown = Reflect.get(input, field)
    if (typeof value === 'string') ids.push(value)
    else if (Array.isArray(value))
      for (const item of value) if (typeof item === 'string') ids.push(item)
  }
  return ids
}

const snapshotSchema = v.object({
  images: v.array(v.object({ mediaType: v.string(), data: v.string() }))
})

const blobAnswerSchema = v.union([
  v.object({ mediaType: v.string(), data: v.string() }),
  v.object({ missing: v.literal(true) })
])

/** The app's blobs and what it knows of layers and comments, through a document's tab. */
function documentIO(
  channel: DocumentChannel,
  documentId: string
): { blobs: BlobStore; source: AttachmentSource } {
  return {
    blobs: {
      async put(sha256, mediaType, data) {
        await channel.request('data.blob.put', { documentId, sha256, mediaType, data })
      },
      async get(sha256) {
        const answer = v.safeParse(
          blobAnswerSchema,
          await channel.request('data.blob.get', { documentId, sha256 })
        )
        return answer.success && 'data' in answer.output ? answer.output : null
      }
    },
    source: {
      async layers(nodeIds) {
        const answer = await channel.request('canvas.layers.read', { documentId, nodeIds })
        return v.parse(layersReadResultSchema, answer).layers
      },
      async comments(ids) {
        const answer = await channel.request('data.comments.read', { documentId, ids })
        return v.parse(commentsReadResultSchema, answer).comments
      }
    }
  }
}

/** The anchors as the app renders them, or none when it cannot (03 §2.5 `canvas.snapshot`). */
async function anchorImages(channel: DocumentChannel, documentId: string, nodeIds: string[]) {
  try {
    const parsed = v.safeParse(
      snapshotSchema,
      await channel.request('canvas.snapshot', { documentId, nodeIds })
    )
    return parsed.success ? parsed.output.images : []
  } catch {
    return []
  }
}

/** The OpenPencil MCP server as one thread's agent reaches it: its session names the thread. */
function mcpFor(mcp: { url: string; token: string | null }, threadId: string) {
  const headers: Record<string, string> = {
    'x-openpencil-agent': 'thread',
    'x-openpencil-chat': mcpChatId(threadId)
  }
  if (mcp.token) headers.Authorization = `Bearer ${mcp.token}`
  return { url: mcp.url, headers }
}

/** A run's model, effort and mode: the message's, else the thread's, else its agent's. */
function settingsFor(settings: RunSettings | undefined, record: ThreadRecord, agent: AgentDef) {
  return {
    model: settings?.model ?? record.settings.model ?? agent.model,
    effort: settings?.effort ?? record.settings.effort ?? agent.effort,
    mode: settings?.mode ?? record.settings.mode ?? agent.mode
  }
}

/** What the agent is told about its thread before every turn (04 §3.4). */
function instructionsFor(record: ThreadRecord, agent: AgentDef): string {
  return [
    '# OpenFigma thread',
    `- Thread: ${record.id} (agent: ${agent.name})`,
    '- Document: the one open in OpenPencil; reach it with the openpencil tools (get_current_page, get_selection).',
    `- Anchor layer IDs: ${record.anchors.length > 0 ? record.anchors.join(', ') : 'none (the whole document)'}`,
    '- Edit the document only through the openpencil MCP tools. Never use subagents.',
    '- Answer in the language the person writes in.',
    agent.instructions ? `\n${agent.instructions}` : ''
  ].join('\n')
}

/**
 * Threads on this machine (03 §2.4): starts a run for a message, streams what the agent does to
 * every tab, and writes its session to the shared transcript through the document's tab.
 */
export function createThreadService(options: ThreadServiceOptions) {
  const runs = new Map<string, ActiveRun>()
  const requests = permissionRequests({
    broadcast: options.broadcast,
    timeoutMs: options.permissionTimeoutMs
  })
  /** Tools allowed for the rest of a thread, on this machine only (03 §2.4 `remember: 'thread'`). */
  const remembered = new Map<string, Set<string>>()
  const rememberedIn = (threadId: string) => remembered.get(threadId) ?? new Set<string>()

  let offered: Promise<ModelOption[]> | null = null
  /** The models this machine's CLI offers, asked once; asked again after a failure. */
  async function listModels(): Promise<ModelOption[]> {
    offered ??= options.runner.models().catch(() => {
      offered = null
      return []
    })
    return offered
  }

  /** The model and effort a run uses: the requested ones, or the nearest this machine has. */
  async function runModel(requested: string, effort: string | undefined) {
    const { model, fallback } = pickModel(requested, await listModels())
    return {
      model: model?.id ?? requested,
      effort: pickEffort(effort, model),
      fallbackFrom: fallback ? requested : null
    }
  }

  /** Adds up what the thread's runs used and shows how full its context is (05 §5.5). */
  function recordUsage(
    channel: DocumentChannel,
    documentId: string,
    record: ThreadRecord,
    runId: string,
    report: RunUsage
  ) {
    const before = record.usage ?? { inputTokens: 0, outputTokens: 0, costUsd: 0, runs: 0 }
    const usage = {
      inputTokens: before.inputTokens + report.inputTokens,
      outputTokens: before.outputTokens + report.outputTokens,
      costUsd: before.costUsd + report.costUsd,
      runs: before.runs + 1,
      contextUsed: report.contextUsed,
      contextWindow: report.contextWindow
    }
    options.broadcast({
      method: 'context.usage',
      params: {
        documentId,
        threadId: record.id,
        runId,
        used: report.contextUsed,
        window: report.contextWindow,
        costUsd: usage.costUsd
      }
    })
    void patch(channel, documentId, record.id, { usage }).catch(() => undefined)
  }

  /** Says in the conversation that the run uses another model than the thread's (03 §2.4). */
  async function noteFallback(
    channel: DocumentChannel,
    documentId: string,
    threadId: string,
    runId: string,
    from: string,
    to: string
  ) {
    const line = noticeLine('claude', runId, { kind: 'modelFallback', from, to })
    await channel.request('data.lines.append', { documentId, threadId, lines: [line] })
    options.broadcast({
      method: 'message.completed',
      params: { documentId, threadId, runId, line }
    })
  }

  function channelOf(documentId: string): DocumentChannel {
    const channel = options.channel(documentId)
    if (!channel) throw new RPCError(RPC_ERROR.badState, 'No tab has this document open')
    return channel
  }

  async function readThread(
    channel: DocumentChannel,
    documentId: string,
    id: string
  ): Promise<ThreadRecord> {
    const answer = await channel.request('data.thread.read', { documentId, id })
    const parsed = v.safeParse(v.object({ record: v.nullable(threadRecordSchema) }), answer)
    if (!parsed.success || !parsed.output.record)
      throw new RPCError(RPC_ERROR.threadNotFound, `No thread ${id}`)
    return parsed.output.record
  }

  async function readAgent(
    channel: DocumentChannel,
    documentId: string,
    id: string
  ): Promise<AgentDef> {
    const answer = await channel.request('data.agent.get', { documentId, id })
    const parsed = v.safeParse(v.object({ agent: v.nullable(agentDefSchema) }), answer)
    if (!parsed.success || !parsed.output.agent)
      throw new RPCError(RPC_ERROR.agentMissing, `No agent ${id}`)
    return parsed.output.agent
  }

  async function patch(
    channel: DocumentChannel,
    documentId: string,
    id: string,
    values: ThreadPatch,
    clear: ThreadClearable[] = []
  ) {
    const patch: ThreadPatch = { ...values, updatedAt: new Date().toISOString() }
    await channel.request('data.thread.patch', { documentId, id, patch, clear })
  }

  function setState(
    channel: DocumentChannel,
    documentId: string,
    record: ThreadRecord,
    state: ThreadRecord['state'],
    reason?: string
  ) {
    options.broadcast({
      method: 'thread.state',
      params: { documentId, threadId: record.id, state, reason }
    })
    if (reason) return patch(channel, documentId, record.id, { state, stateReason: reason })
    return patch(channel, documentId, record.id, { state }, ['stateReason'])
  }

  /**
   * One tool call's permission (03 §1.5): the mode decides, or the person does through a box
   * while the thread shows it waits on them.
   */
  async function permit(
    at: {
      channel: DocumentChannel
      documentId: string
      record: ThreadRecord
      runId: string
      mode: PermissionMode
      cwd: string
      readOnly: ReadonlySet<string> | null
    },
    toolName: string,
    input: Record<string, unknown>,
    signal: AbortSignal
  ): Promise<PermissionDecision> {
    const { channel, documentId, record, runId } = at
    const verdict = decide(toolName, input, { ...at, remembered: rememberedIn(record.id) })
    if (verdict.behavior !== 'ask') return verdict
    const tool = toolName.replace(OPENPENCIL_PREFIX, '')
    await setState(
      channel,
      documentId,
      record,
      'awaitingInput',
      PERMISSION_REASON_PREFIX + tool
    ).catch(() => undefined)
    const outcome = await requests.ask(
      { documentId, threadId: record.id, runId },
      toolName,
      input,
      signal
    )
    // Back to work once nothing else in this run waits on the person.
    if (requests.waitingIn(record.id) === 0 && runs.get(record.id)?.runId === runId)
      await setState(channel, documentId, record, 'active').catch(() => undefined)
    if (outcome.behavior === 'deny')
      return { behavior: 'deny', message: denialMessage(outcome, tool) }
    if (outcome.remember === 'thread')
      remembered.set(record.id, rememberedIn(record.id).add(toolName))
    return { behavior: 'allow' }
  }

  async function run(
    documentId: string,
    record: ThreadRecord,
    author: string,
    message: OutgoingMessage,
    settings?: RunSettings
  ) {
    if (runs.has(record.id))
      throw new RPCError(RPC_ERROR.busy, 'This thread is already running', { reason: 'running' })
    const channel = channelOf(documentId)
    const agent = await readAgent(channel, documentId, record.agent)
    const runId = newRunId()
    const sessionId = record.sessions.claude?.id ?? (await claudeSessionId(record.id))
    const cwd = join(options.workRoot, documentId.replaceAll(/[^\w-]/g, '_'), record.id)
    await mkdir(cwd, { recursive: true })
    const existing = await channel.request('data.lines.load', { documentId, threadId: record.id })
    const loaded = v.safeParse(v.object({ lines: v.array(transcriptLineSchema) }), existing)
    // What the CLI wrote before; the Companion's notices are not part of its session.
    const history = (loaded.success ? loaded.output.lines : []).filter((line) => !line.notice)
    const wanted = settingsFor(settings, record, agent)
    const { model, effort, fallbackFrom } = await runModel(wanted.model, wanted.effort)
    const mode = wanted.mode
    const readOnly = (await options.readOnlyTools?.()) ?? null
    // The first message shows the agent its anchors (FR-B07); later ones have them in the session.
    const images =
      history.length === 0 && record.anchors.length > 0
        ? await anchorImages(channel, documentId, record.anchors)
        : []
    const io = documentIO(channel, documentId)
    const composed = await composeMessage(message, { cwd, ...io })
    let humanPending = true
    // The last shared line: each new one links to it (see `shareableLines`).
    let tip = chainTip(history)

    await patch(channel, documentId, record.id, {
      runner: { ...options.peer, since: new Date().toISOString() },
      sessions: { ...record.sessions, claude: { id: sessionId } },
      settings: { ...record.settings, ...settings }
    })
    await setState(channel, documentId, record, 'active')
    if (fallbackFrom) await noteFallback(channel, documentId, record.id, runId, fallbackFrom, model)
    options.broadcast({
      method: 'run.started',
      params: { documentId, threadId: record.id, runId, cli: 'claude', model }
    })
    const started = Date.now()

    const handle = options.runner.start(
      {
        sessionId,
        resume: history.length > 0,
        prompt: composed.prompt,
        images: [...images, ...composed.images],
        model,
        effort,
        mode,
        cwd,
        instructions: instructionsFor(record, agent),
        mcp: options.mcp ? mcpFor(options.mcp, record.id) : null,
        allowedTools: [...(readOnly ?? [])]
          .filter((tool) => !ALWAYS_ASK.has(tool))
          .map((tool) => OPENPENCIL_PREFIX + tool),
        canUseTool: (toolName, input, { signal }) =>
          permit(
            { channel, documentId, record, runId, mode, cwd, readOnly },
            toolName,
            input,
            signal
          ),
        maxTurns: agent.maxTurns,
        transcript: {
          load: async () =>
            history.length > 0
              ? Promise.all(sessionEntries(history).map((entry) => restoreEntry(entry, io.blobs)))
              : null,
          append: async (written: SessionEntry[]) => {
            // Images and large tool results go out as blobs, so the transcript stays small.
            const entries: SessionEntry[] = []
            for (const entry of written) entries.push((await offloadEntry(entry, io.blobs)).entry)
            const shared = shareableLines(
              entries,
              humanPending
                ? { cli: 'claude', runId, tip, author, attachments: message }
                : { cli: 'claude', runId, tip }
            )
            tip = shared.tip
            const lines = shared.lines
            if (lines.some((line) => line.author !== undefined)) humanPending = false
            if (lines.length === 0) return
            await channel.request('data.lines.append', { documentId, threadId: record.id, lines })
            for (const line of lines) {
              options.broadcast({
                method: 'message.completed',
                params: { documentId, threadId: record.id, runId, line }
              })
            }
          }
        }
      },
      {
        delta: (messageId, kind, text) =>
          options.broadcast({
            method: 'message.delta',
            params: { documentId, threadId: record.id, runId, messageId, kind, text }
          }),
        toolCalled: (callId, name, input) =>
          options.broadcast({
            method: 'tool.called',
            params: {
              documentId,
              threadId: record.id,
              runId,
              callId,
              name,
              input,
              nodeIds: nodeIdsOf(input)
            }
          }),
        toolResult: (callId, ok, summary) =>
          options.broadcast({
            method: 'tool.result',
            params: { documentId, threadId: record.id, runId, callId, ok, summary }
          }),
        usage: (report) => recordUsage(channel, documentId, record, runId, report)
      }
    )
    runs.set(record.id, { runId, handle })

    void (async () => {
      const outcome: RunResult = await handle.done
      runs.delete(record.id)
      requests.cancel(record.id)
      options.broadcast({
        method: 'run.ended',
        params: {
          documentId,
          threadId: record.id,
          runId,
          result: outcome.result,
          durationMs: Date.now() - started,
          error: outcome.error
        }
      })
      try {
        await patch(channel, documentId, record.id, {}, ['runner'])
        await setState(
          channel,
          documentId,
          record,
          outcome.result === 'error' ? 'error' : 'complete',
          outcome.error
        )
      } catch (error) {
        process.stderr.write(
          `[threads] could not record the end of ${record.id}: ${String(error)}\n`
        )
      }
    })()
    return { runId }
  }

  return {
    async create(params: ThreadsCreateParams) {
      const channel = channelOf(params.documentId)
      const agent = await readAgent(channel, params.documentId, params.agent)
      const now = new Date().toISOString()
      const record: ThreadRecord = {
        id: params.id,
        agent: agent.id,
        agentName: agent.name,
        anchors: params.anchors,
        title: params.title,
        state: 'pending',
        origin: params.origin,
        cli: agent.runtime,
        settings: params.settings ?? {},
        sessions: {},
        createdBy: params.author,
        createdAt: now,
        updatedAt: now
      }
      await channel.request('data.thread.put', { documentId: params.documentId, record })
      const { runId } = await run(
        params.documentId,
        record,
        params.author,
        params.firstMessage,
        params.settings
      )
      return { id: record.id, state: 'active' as const, runId }
    },

    async send(params: ThreadsSendParams) {
      const channel = channelOf(params.documentId)
      const record = await readThread(channel, params.documentId, params.id)
      const theirs = record.runner && record.runner.peer !== options.peer.peer
      if (theirs && record.runner) {
        throw new RPCError(RPC_ERROR.locked, 'Another machine is running this thread', {
          runner: record.runner
        })
      }
      return run(params.documentId, record, params.author, params.message, params.settings)
    },

    async interrupt(id: string) {
      requests.cancel(id)
      await runs.get(id)?.handle.interrupt()
      return { ok: true }
    },

    /** The person's answer to a permission box (03 §2.4 `permission.respond`). */
    respondPermission(answer: PermissionAnswer) {
      if (!requests.respond(answer))
        throw new RPCError(RPC_ERROR.badState, 'The request was already answered or timed out')
      return { ok: true }
    },

    /** The models this machine's CLI offers (03 §2.4 `models.list`). */
    models: async () => ({ models: await listModels() }),

    /** Permission boxes still open in a document, sent again to a tab that subscribes. */
    openRequests: (documentId: string) => requests.openIn(documentId),

    /** Runs still going, for a clean shutdown. */
    running: () => [...runs.keys()]
  }
}

export type ThreadService = ReturnType<typeof createThreadService>
