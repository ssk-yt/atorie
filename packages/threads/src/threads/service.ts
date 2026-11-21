import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'

import { RPC_ERROR, RPCError } from '#threads/protocol/errors'
import {
  transcriptLineSchema,
  type AgentDef,
  type OutgoingMessage,
  type RunSettings,
  type RunTrigger,
  type ThreadNotification,
  type ThreadRecord,
  type ThreadsCreateParams,
  type ThreadsSendParams,
  type Via
} from '#threads/protocol/schema'
import type { RateLimitReport, RunHandle, RunResult } from '#threads/runners/types'
import * as v from 'valibot'

import { composeMessage } from './attachments'
import { restoreEntry } from './blobs'
import { anchorImages, documentIO, instructionsFor, mcpFor, settingsFor } from './context'
import { keep, rateLimitParams } from './events'
import { claudeSessionId, newRunId } from './ids'
import { chainTip, sessionEntries } from './lines'
import { createModelPicker } from './models'
import {
  ALWAYS_ASK,
  OPENPENCIL_PREFIX,
  permissionRequests,
  rememberedTools,
  type PermissionAnswer
} from './permissions'
import { createProcessIO, log, type Warm } from './process-io'
import { createRecords } from './records'
import { createMessageQueue, createScheduler, waitReason } from './scheduler'
import { bundledSkills, cliSkillNames, type SkillInfo } from './skills'

export type { DocumentChannel } from './context'
export { GRACE_MS, type ThreadServiceOptions } from './options'
import { GRACE_MS, type ThreadServiceOptions } from './options'

export { PERMISSION_REASON_PREFIX } from './process-io'

/** What a run is for: what started it, a message's origin in another thread, and whether it waits. */
type RunHow = { trigger: RunTrigger; via?: Via; mode?: 'steer' | 'queue' }

/** A run waiting for its turn to start, or running. */
type ActiveRun = {
  runId: string
  handle?: RunHandle
  /** Stopped before its turn started: it never sends. */
  stopped: boolean
  cancel(): void
}

const linesSchema = v.object({ lines: v.array(transcriptLineSchema) })

/**
 * Threads on this machine (03 §2.4): starts a run for a message when the scheduler lets it,
 * streams what the agent does to every tab, writes its session to the shared transcript through
 * the document's tab, and keeps the CLI up for a while after, so the next message starts at once.
 */
export function createThreadService(options: ThreadServiceOptions) {
  const store = options.store
  /**
   * Sends a notification to the tabs, kept in the event log first with its number (`seq`), so a
   * tab that reconnects gets what it missed (03 §2.4 `threads.subscribe` `since`). Streamed text
   * is not kept: it is never sent again (03 §2.6).
   */
  function broadcast(notification: ThreadNotification) {
    options.broadcast(notification, store ? keep(store, notification) : undefined)
  }
  const runs = new Map<string, ActiveRun>()
  const warms = new Map<string, Warm>()
  const focus = new Map<string, { open: boolean; visible: boolean; focused: boolean }>()
  const grace = { ...GRACE_MS, ...options.grace }
  const scheduler = options.scheduler ?? createScheduler({})
  // The ceiling the person set last time, kept by the store.
  const savedCeiling = store?.settings.get('maxParallel')
  if (typeof savedCeiling === 'number') scheduler.setCeiling(savedCeiling)
  const requests = permissionRequests({
    broadcast,
    timeoutMs: options.permissionTimeoutMs
  })
  const { rememberedFor, remember } = rememberedTools(store)
  const records = createRecords({ channel: options.channel, broadcast })
  const { channelOf, readThread, readAgent, patch, setState } = records

  /** A usage limit changed: the panel shows it, and a spent one holds new runs (02 §2.2). */
  function noteLimit(report: RateLimitReport) {
    scheduler.noteLimit(report)
    broadcast({ method: 'rateLimit', params: rateLimitParams(report) })
  }

  const io = createProcessIO({
    broadcast,
    records,
    requests,
    rememberedIn: rememberedFor,
    remember,
    noteLimit
  })
  const { noteFallback, permit, written, eventsFor } = io

  let bundled: Promise<SkillInfo[]> | null = null
  /** The bundled skills, read once. */
  const skills = () => (bundled ??= bundledSkills())

  const { list: listModels, pick: runModel } = createModelPicker(() => options.runner.models())
  const queued = createMessageQueue()

  /** Starts a thread's CLI, resuming its session from the shared transcript. */
  async function openWarm(
    documentId: string,
    record: ThreadRecord,
    agent: AgentDef,
    settings: RunSettings | undefined
  ): Promise<Warm> {
    const channel = channelOf(documentId)
    const sessionId = record.sessions.claude?.id ?? (await claudeSessionId(record.id))
    const cwd = join(options.workRoot, documentId.replaceAll(/[^\w-]/g, '_'), record.id)
    await mkdir(cwd, { recursive: true })
    const loaded = v.safeParse(
      linesSchema,
      await channel.request('data.lines.load', { documentId, threadId: record.id })
    )
    // What the CLI wrote before; the Companion's notices are not part of its session.
    const history = (loaded.success ? loaded.output.lines : []).filter((line) => !line.notice)
    const wanted = settingsFor(settings, record, agent)
    const { model, effort } = await runModel(wanted.model, wanted.effort)
    const readOnly = (await options.readOnlyTools?.()) ?? null
    const io = documentIO(channel, documentId)
    const warm: Warm = {
      threadId: record.id,
      documentId,
      channel,
      record,
      model,
      effort,
      mode: wanted.mode,
      sessionId,
      cwd,
      history,
      turns: 0,
      readOnly,
      io,
      tip: chainTip(history),
      turn: null,
      early: [],
      grace: null,
      closed: false,
      session: options.runner.open({
        sessionId,
        resume: history.length > 0,
        model,
        effort,
        mode: wanted.mode,
        cwd,
        instructions: instructionsFor(record, agent),
        mcp: options.mcp ? mcpFor(options.mcp, record.id) : null,
        allowedTools: [...(readOnly ?? [])]
          .filter((tool) => !ALWAYS_ASK.has(tool))
          .map((tool) => OPENPENCIL_PREFIX + tool),
        canUseTool: (toolName, input, { signal }) => permit(warm, toolName, input, signal),
        maxTurns: agent.maxTurns,
        skills: cliSkillNames(agent.skills, await skills()),
        transcript: {
          load: async () =>
            history.length > 0
              ? Promise.all(sessionEntries(history).map((entry) => restoreEntry(entry, io.blobs)))
              : null,
          append: (entries) => written(warm, entries)
        },
        events: {
          delta: (...args) => events.delta(...args),
          toolCalled: (...args) => events.toolCalled(...args),
          toolResult: (...args) => events.toolResult(...args),
          usage: (report) => events.usage(report),
          rateLimit: noteLimit
        }
      })
    }
    const events = eventsFor(warm)
    warms.set(record.id, warm)
    store?.sessions.opened({ threadId: record.id, documentId, sessionId, cwd })
    log(
      record.id,
      `CLI started${history.length > 0 ? ', resuming' : ''} (${model}, ${effort ?? 'default'})`
    )
    // A process that ends on its own is started again for the next message.
    void (async () => {
      await warm.session.ended
      if (warms.get(record.id) === warm) warms.delete(record.id)
    })()
    return warm
  }

  async function closeWarm(warm: Warm) {
    if (warm.closed) return
    warm.closed = true
    log(warm.threadId, 'CLI ended')
    store?.sessions.state(warm.threadId, 'none')
    if (warm.grace) clearTimeout(warm.grace)
    if (warms.get(warm.threadId) === warm) warms.delete(warm.threadId)
    await warm.session.close().catch(() => undefined)
  }

  /** Keeps an idle CLI for as long as its window's place says (02 §2.2), then ends it. */
  function scheduleGrace(warm: Warm) {
    if (warm.grace) clearTimeout(warm.grace)
    warm.grace = null
    if (warm.turn || warm.closed) return
    const seen = focus.get(warm.threadId)
    if (seen?.focused) return
    let ms = grace.closed
    if (seen?.open) ms = seen.visible ? grace.visible : grace.hidden
    if (ms <= 0) void closeWarm(warm)
    else warm.grace = setTimeout(() => void closeWarm(warm), ms)
  }

  /**
   * The thread's CLI for this message: the one already up, brought in line with the settings, or
   * a new one. Effort is fixed when a process starts, so a new effort starts a new one.
   */
  async function warmFor(
    documentId: string,
    record: ThreadRecord,
    agent: AgentDef,
    settings: RunSettings | undefined
  ): Promise<{ warm: Warm; fallbackFrom: string | null }> {
    const wanted = settingsFor(settings, record, agent)
    const { model, effort, fallbackFrom } = await runModel(wanted.model, wanted.effort)
    let warm = warms.get(record.id)
    if (warm && (warm.closed || warm.documentId !== documentId || warm.effort !== effort)) {
      await closeWarm(warm)
      warm = undefined
    }
    if (!warm) return { warm: await openWarm(documentId, record, agent, settings), fallbackFrom }
    log(record.id, 'CLI already up')
    warm.record = record
    if (warm.model !== model) {
      await warm.session.setModel(model)
      warm.model = model
    }
    if (warm.mode !== wanted.mode) {
      await warm.session.setMode(wanted.mode)
      warm.mode = wanted.mode
    }
    return { warm, fallbackFrom }
  }

  /** The first message shows the agent its anchors (FR-B07); later ones have them in the session. */
  async function anchorsFor(warm: Warm, record: ThreadRecord) {
    if (warm.history.length > 0 || warm.turns > 0 || record.anchors.length === 0) return []
    return anchorImages(warm.channel, warm.documentId, record.anchors)
  }

  /** The run's turn: the CLI takes the message, and the transcript gets what it writes. */
  async function begin(
    at: { documentId: string; record: ThreadRecord; agent: AgentDef; active: ActiveRun },
    author: string,
    message: OutgoingMessage,
    settings: RunSettings | undefined,
    how: RunHow
  ) {
    const { documentId, record, active } = at
    const { runId } = active
    const { warm, fallbackFrom } = await warmFor(documentId, record, at.agent, settings)
    if (warm.grace) clearTimeout(warm.grace)
    warm.grace = null
    const { channel } = warm
    const anchors = await anchorsFor(warm, record)
    const composed = await composeMessage(message, { cwd: warm.cwd, ...warm.io })
    await patch(channel, documentId, record.id, {
      runner: { ...options.peer, since: new Date().toISOString() },
      sessions: { ...record.sessions, claude: { id: warm.sessionId } },
      settings: { ...record.settings, ...settings }
    })
    await setState(channel, documentId, record.id, 'active')
    if (fallbackFrom) await noteFallback(warm, runId, fallbackFrom)
    broadcast({
      method: 'run.started',
      params: {
        documentId,
        threadId: record.id,
        runId,
        cli: 'claude',
        model: warm.model,
        trigger: how.trigger,
        startedBy: author
      }
    })
    warm.turn = {
      runId,
      author,
      message,
      trigger: how.trigger,
      via: how.via,
      mode: warm.mode,
      humanPending: true,
      started: Date.now()
    }
    store?.sessions.state(record.id, 'running')
    warm.turns += 1
    // What the CLI wrote as it started is this turn's.
    const early = warm.early.splice(0)
    if (early.length > 0) await written(warm, early)
    const images = [...anchors, ...composed.images]
    if (active.stopped) {
      await finish(warm, runId, { result: 'interrupted' })
      return
    }
    log(record.id, `turn ${runId} sent to the CLI`)
    const handle = warm.session.send({ prompt: composed.prompt, images })
    active.handle = handle
    await finish(warm, runId, await handle.done)
  }

  async function finish(warm: Warm, runId: string, outcome: RunResult) {
    log(warm.threadId, `turn ${runId} ended: ${outcome.result}`)
    const started = warm.turn?.started ?? Date.now()
    warm.turn = null
    const { channel, documentId, threadId } = warm
    runs.delete(threadId)
    requests.cancel(threadId)
    scheduler.release(threadId)
    const next = queued.next(threadId)
    // A process that failed is not kept; the next message starts a fresh one. Decided before the
    // tabs hear the run ended, so a message sent at once finds the process as it will be.
    if (outcome.result === 'error') void closeWarm(warm)
    else {
      store?.sessions.state(threadId, 'warm')
      scheduleGrace(warm)
    }
    broadcast({
      method: 'run.ended',
      params: {
        documentId,
        threadId,
        runId,
        result: outcome.result,
        durationMs: Date.now() - started,
        error: outcome.error
      }
    })
    try {
      // The agent may have said it waits on the person (`set_thread_summary`).
      const said = (await readThread(channel, documentId, threadId).catch(() => null))?.endState
      const state = outcome.result === 'error' ? 'error' : (said ?? 'complete')
      await patch(channel, documentId, threadId, {}, ['runner', 'endState'])
      await setState(channel, documentId, threadId, state, outcome.error)
    } catch (error) {
      process.stderr.write(`[threads] could not record the end of ${threadId}: ${String(error)}\n`)
    }
    next?.()
  }

  /** A run that failed before its turn could start. */
  async function failBefore(documentId: string, threadId: string, runId: string, error: unknown) {
    const warm = warms.get(threadId)
    if (warm) {
      await finish(warm, runId, { result: 'error', error: String(error) })
      return
    }
    runs.delete(threadId)
    scheduler.release(threadId)
    const channel = options.channel(documentId)
    if (channel)
      await setState(channel, documentId, threadId, 'error', String(error)).catch(() => undefined)
  }

  /** Refuses before anything is written when Claude Code is missing or logged out (03 §2.3). */
  async function requireCLI() {
    const cli = await options.cliStatus?.()
    if (!cli || (cli.found && cli.loggedIn)) return
    throw new RPCError(
      RPC_ERROR.cliMissing,
      cli.found ? 'Claude Code is not logged in' : 'Claude Code is not installed',
      { cli: 'claude', loggedIn: cli.loggedIn }
    )
  }

  /**
   * A message for a thread: it waits for the scheduler, then runs. The answer comes at once; the
   * thread shows it waits (`pending` with the reason) until its turn starts.
   */
  async function run(
    documentId: string,
    record: ThreadRecord,
    author: string,
    message: OutgoingMessage,
    settings?: RunSettings,
    how: RunHow = { trigger: 'user' }
  ): Promise<{ runId?: string; queued?: true }> {
    if (runs.has(record.id) && how.mode === 'queue') {
      // Sent as the run ends, with the thread as it is then.
      const later = () => {
        void (async () => {
          const fresh = await readThread(channelOf(documentId), documentId, record.id)
          await run(documentId, fresh, author, message, settings, how)
        })().catch((error: unknown) => log(record.id, `queued message failed: ${String(error)}`))
      }
      queued.add(record.id, later)
      return { queued: true }
    }
    if (runs.has(record.id))
      throw new RPCError(RPC_ERROR.busy, 'This thread is already running', { reason: 'running' })
    await requireCLI()
    const channel = channelOf(documentId)
    const agent = await readAgent(channel, documentId, record.agent)
    const runId = newRunId()
    const ticket = scheduler.admit(record.id, (reason) => {
      void setState(channel, documentId, record.id, 'pending', waitReason(reason)).catch(
        () => undefined
      )
    })
    let admitted = false
    const active: ActiveRun = {
      runId,
      stopped: false,
      cancel: () => {
        active.stopped = true
        // Still in line: out of it, back as it was. Let in already: its turn ends unsent.
        if (admitted) return
        ticket.cancel()
        runs.delete(record.id)
        const state = record.state === 'pending' ? 'pending' : 'complete'
        void setState(channel, documentId, record.id, state).catch(() => undefined)
      }
    }
    runs.set(record.id, active)
    void (async () => {
      try {
        await ticket.admitted
        admitted = true
      } catch {
        return // Taken out of the line.
      }
      try {
        await begin({ documentId, record, agent, active }, author, message, settings, how)
      } catch (error) {
        await failBefore(documentId, record.id, runId, error)
      }
    })()
    return { runId }
  }

  return {
    async create(params: ThreadsCreateParams) {
      await requireCLI()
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
      const { firstMessage, settings } = params
      const how = { trigger: params.trigger ?? 'user', via: params.via }
      const { runId } = await run(
        params.documentId,
        record,
        params.author,
        firstMessage,
        settings,
        how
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
      const how = { trigger: params.trigger ?? 'user', via: params.via, mode: params.mode }
      return run(params.documentId, record, params.author, params.message, params.settings, how)
    },

    /**
     * The app took the thread's last exchange back and cut its transcript there (03 §2.4
     * `threads.rewind`): its CLI ends, so the next run resumes from the shorter transcript and the
     * agent forgets the exchange too. A thread running now is refused.
     */
    async rewind(id: string) {
      if (runs.has(id))
        throw new RPCError(RPC_ERROR.busy, 'This thread is running', { reason: 'running' })
      const warm = warms.get(id)
      if (warm) await closeWarm(warm)
      return { ok: true }
    },

    /**
     * Someone started typing in a thread (03 §2.4 `threads.typing`): its CLI starts now, so the
     * message finds it up (02 §2.2). Takes no lock, and does nothing for a thread running elsewhere.
     */
    async typing(params: { documentId: string; id: string; typing: boolean }) {
      const warm = warms.get(params.id)
      if (warm) {
        scheduleGrace(warm)
        return { ok: true }
      }
      if (!params.typing || runs.has(params.id)) return { ok: true }
      const channel = channelOf(params.documentId)
      const record = await readThread(channel, params.documentId, params.id)
      if (record.runner && record.runner.peer !== options.peer.peer) return { ok: true }
      const agent = await readAgent(channel, params.documentId, record.agent)
      scheduleGrace(await openWarm(params.documentId, record, agent, undefined))
      return { ok: true }
    },

    /** Where a thread's window is (03 §2.4 `ui.focus`), for how long its CLI stays up. */
    focus(params: { threadId: string; open: boolean; visible: boolean; focused: boolean }) {
      const { open, visible, focused } = params
      focus.set(params.threadId, { open, visible, focused })
      if (focused) store?.sessions.focused(params.threadId)
      const warm = warms.get(params.threadId)
      if (warm) scheduleGrace(warm)
      return { ok: true }
    },

    async interrupt(id: string) {
      requests.cancel(id)
      const active = runs.get(id)
      if (active?.handle) await active.handle.interrupt()
      else active?.cancel()
      return { ok: true }
    },

    /** The person's answer to a permission box (03 §2.4 `permission.respond`). */
    respondPermission(answer: PermissionAnswer) {
      if (!requests.respond(answer))
        throw new RPCError(RPC_ERROR.badState, 'The request was already answered or timed out')
      return { ok: true }
    },

    /** The skills an agent can be given (03 §2.4 `skills.list`). */
    skills: async () => ({ skills: await skills() }),

    /** The models this machine's CLI offers (03 §2.4 `models.list`). */
    models: async () => ({ models: await listModels() }),

    /** Permission boxes still open in a document, sent again to a tab that subscribes. */
    openRequests: (documentId: string) => requests.openIn(documentId),

    /** The usage limits as last reported, sent again to a tab that subscribes. */
    limits: () =>
      scheduler
        .limits()
        .map((report) => ({ method: 'rateLimit' as const, params: rateLimitParams(report) })),

    scheduler,

    /** The most threads that run at once on this machine, kept for the next start (05 §11.1). */
    setMaxParallel(maxParallel: number) {
      scheduler.setCeiling(maxParallel)
      store?.settings.set('maxParallel', scheduler.ceiling)
      return scheduler.ceiling
    },

    /**
     * What a tab that subscribes missed since the event it last saw, and where it is now
     * (03 §2.4 `threads.subscribe` `since`).
     */
    eventsSince: (documentId: string, since: number) =>
      store?.events.since(documentId, since) ?? [],
    latestEvent: (documentId: string) => store?.events.latest(documentId) ?? 0,

    /** Which threads have a CLI up, running or waiting for the next message. */
    warm: () => [...warms.keys()],

    /** Runs still going, for a clean shutdown. */
    running: () => [...runs.keys()],

    /** Ends every CLI, as the Companion stops. */
    async closeAll() {
      await Promise.all([...warms.values()].map((warm) => closeWarm(warm)))
    }
  }
}

export type ThreadService = ReturnType<typeof createThreadService>
