import { LINES_WAITING } from '#threads/protocol/compaction'
import { RPC_ERROR, RPCError } from '#threads/protocol/errors'
import { LOCK_SETTLE_MS, TAKEOVER_AFTER_MS } from '#threads/protocol/locks'
import { restorePreface, restoresAnswered } from '#threads/protocol/restores'
import {
  type AgentDef,
  type CLIName,
  type OutgoingMessage,
  type RunSettings,
  type ThreadNotification,
  type ThreadRecord,
  type ThreadsCreateParams,
  type ThreadsSendParams
} from '#threads/protocol/schema'
import { runSettingsOf } from '#threads/protocol/settings'
import type { ThreadsTakeoverParams } from '#threads/protocol/takeover/schema'
import type { RateLimitReport, RunResult } from '#threads/runners/types'

import { composeMessage } from './attachments'
import { createCompaction } from './compaction'
import { startedPatch } from './context'
import { keep, rateLimitParams } from './events'
import { newRunId } from './ids'
import { createLocks, holderIn, type Peer } from './locks'
import { createModels } from './models'
import { permissionRequests, rememberedTools, type PermissionAnswer } from './permissions'
import { createProcessIO, log, type Turn, type Warm } from './process-io'
import { createRecords } from './records'
import type { ActiveRun, RunHow } from './runs'
import { createMessageQueue, createScheduler, waitReason, type WaitReason } from './scheduler'
import { bundledSkills, type SkillInfo } from './skills'
import { createWarms } from './warms'

export type { DocumentChannel } from './context'
export { GRACE_MS, type ThreadServiceOptions } from './options'
import { requireCLI, requireEditor, type ThreadServiceOptions } from './options'

export { PERMISSION_REASON_PREFIX } from './process-io'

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
  const scheduler = options.scheduler ?? createScheduler({})
  // The ceiling the person set last time, kept by the store.
  const savedCeiling = store?.settings.get('maxParallel')
  if (typeof savedCeiling === 'number') scheduler.setCeiling(savedCeiling)
  const requests = permissionRequests({
    broadcast,
    timeoutMs: options.permissionTimeoutMs
  })
  const { rememberedFor, remember } = rememberedTools(store)
  const records = createRecords({
    channel: options.channel,
    broadcast,
    awaitChannel: options.awaitChannel,
    outOfStep: options.outOfStep,
    catchingUp: options.catchingUp
  })
  const { channelOf, followingChannel, readThread, readAgent, patch, setState } = records
  const locks = createLocks({
    records,
    broadcast,
    ownsPeer: options.ownsPeer ?? ((peer: string) => peer === options.peer.peer),
    stopRun(threadId) {
      requests.cancel(threadId)
      void runs.get(threadId)?.handle?.interrupt()
    },
    takeoverAfterMs: options.takeoverAfterMs ?? TAKEOVER_AFTER_MS,
    lockSettleMs: options.lockSettleMs ?? LOCK_SETTLE_MS,
    dropLines: (threadId, runId) => io.outbox.drop(threadId, runId),
    unsettled: store?.unsettled
  })

  /** A usage limit changed: the panel shows it, and a spent one holds new runs (02 §2.2). */
  function noteLimit(cli: CLIName, report: RateLimitReport) {
    scheduler.noteLimit(report, cli)
    broadcast({ method: 'rateLimit', params: rateLimitParams(cli, report) })
  }

  const io = createProcessIO({
    broadcast,
    records,
    holdsLock: (warm) => locks.holdsLock(warm),
    lockLost(warm, by) {
      if (warm.turn) locks.loseLock(warm, warm.turn, by, 'taken')
    },
    requests,
    rememberedIn: rememberedFor,
    remember,
    noteLimit,
    mine: locks.mine,
    running: (threadId) => runs.has(threadId),
    writeRetryMs: options.writeRetryMs,
    writeLaterMs: options.writeLaterMs
  })
  const { noteFallback, written, outbox } = io
  const compactIfLong = createCompaction(options.compactOverBytes)

  let bundled: Promise<SkillInfo[]> | null = null
  /** The bundled skills, read once. */
  const skills = () => (bundled ??= bundledSkills())

  // An updated CLI: what waits for a next message is of the old one, and makes room for the new.
  const models = createModels(options, (cli) => {
    for (const warm of warms.values()) if (warm.cli === cli && !warm.turn) void closeWarm(warm)
  })
  const queued = createMessageQueue()
  const { warms, focus, openWarm, closeWarm, scheduleGrace, warmFor, anchorsFor } = createWarms({
    options,
    channel: followingChannel,
    io,
    runModel: models.pick,
    skills,
    noteLimit
  })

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
    // What an earlier run could not get written goes first: a new process resumes from it.
    await outbox.flush(record.id, undefined).catch(() => false)
    const { warm, fallbackFrom } = await warmFor(documentId, record, at.agent, settings)
    if (warm.grace) clearTimeout(warm.grace)
    warm.grace = null
    const { channel } = warm
    // The lock as it is now: another machine may have taken the thread while this run waited.
    const current = await readThread(channel, documentId, record.id)
    if (!locks.mine(current.runner))
      throw new RPCError(RPC_ERROR.locked, 'Another machine is running this thread', {
        runner: current.runner
      })
    const anchors = await anchorsFor(warm, record)
    const from = how.via && { author, ...how.via }
    const composed = await composeMessage(message, {
      cwd: warm.cwd,
      ...warm.io,
      from,
      inlineFiles: warm.cli === 'codex'
    })
    // The design restored since the thread's last run: the agent hears it first (06 §2.4).
    const restored = await channel
      .request('data.restores.since', { documentId, threadId: record.id })
      .catch(() => null)
    const preface = restorePreface(restoresAnswered(restored))
    const prompt = preface ? `${preface}\n\n${composed.prompt}` : composed.prompt
    const started = startedPatch(at, settings, { runId, who: how.who, ...warm })
    // Noted before the lock is written, so no lock is left that the next start does not know.
    store?.unsettled.add({ runId, threadId: record.id, documentId })
    await patch(channel, documentId, record.id, started)
    await setState(channel, documentId, record.id, 'active', undefined, { run: runId })
    if (fallbackFrom) await noteFallback(warm, runId, fallbackFrom)
    broadcast({
      method: 'run.started',
      params: {
        documentId,
        threadId: record.id,
        runId,
        cli: warm.cli,
        model: warm.model,
        trigger: how.trigger,
        startedBy: author,
        peer: how.who.peer
      }
    })
    warm.turn = {
      runId,
      who: how.who,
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
    const handle = warm.session.send({ prompt, images })
    active.handle = handle
    const outcome = await handle.done
    await warm.writing
    await compactIfLong(warm, active, outcome)
    await finish(warm, runId, outcome)
  }

  async function finish(warm: Warm, runId: string, outcome: RunResult) {
    log(warm.threadId, `turn ${runId} ended: ${outcome.result}`)
    const turn = warm.turn
    const started = turn?.started ?? Date.now()
    const lost = turn?.lost
    warm.turn = null
    warm.lastRun = runId
    const { documentId, threadId } = warm
    runs.delete(threadId)
    requests.cancel(threadId)
    scheduler.release(threadId)
    const next = queued.next(threadId)
    // A process that failed is not kept; the next message starts a fresh one. Decided before the
    // tabs hear the run ended, so a message sent at once finds the process as it will be.
    // A run that lost its lock leaves a process whose session went further than the shared
    // transcript: the next run starts from the transcript.
    if (outcome.result === 'error' || lost) void closeWarm(warm)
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
    // The lock is someone else's now, or no tab can write: the record is not this run's to end.
    if (!lost) await endRecord(warm, turn, runId, outcome)
    outbox.later(threadId)
    next?.()
  }

  /**
   * Records how the run ended and lets its lock go, unless another machine took the thread while
   * it ended: then the run yields, as one that lost its lock on the way (03 §2.7).
   */
  async function endRecord(warm: Warm, turn: Turn | null, runId: string, outcome: RunResult) {
    const { channel, documentId, threadId } = warm
    const yieldTo = (by: Peer | null) => {
      void closeWarm(warm)
      if (turn) locks.loseLock(warm, turn, by, 'taken')
    }
    try {
      const record = await readThread(channel, documentId, threadId).catch(() => null)
      if (record && record.runner?.run !== runId) {
        yieldTo(record.runner ?? null)
        return
      }
      // The agent may have said it waits on the person (`set_thread_summary`).
      const state = outcome.result === 'error' ? 'error' : (record?.endState ?? 'complete')
      const reason = outcome.error ?? (outbox.has(threadId) ? LINES_WAITING : undefined)
      await setState(channel, documentId, threadId, state, reason, {
        clear: ['runner', 'endState'],
        run: runId
      })
      store?.unsettled.settled(runId)
    } catch (error) {
      if (error instanceof RPCError && error.code === RPC_ERROR.locked) {
        yieldTo(holderIn(error))
        return
      }
      // No tab came back to write the end: settled when one does, as for a run stopped meanwhile.
      if (error instanceof RPCError && error.code === RPC_ERROR.badState && turn) {
        locks.loseLock(warm, turn, null, 'appGone')
        return
      }
      process.stderr.write(`[threads] could not record the end of ${threadId}: ${String(error)}\n`)
    }
  }

  /** A run that failed before its turn could start. */
  async function failBefore(documentId: string, threadId: string, runId: string, error: unknown) {
    if (error instanceof RPCError && error.code === RPC_ERROR.locked) {
      // Taken while it waited: nothing of the thread is this run's to write.
      runs.delete(threadId)
      scheduler.release(threadId)
      broadcast({
        method: 'thread.lockLost',
        params: { documentId, threadId, runId, by: holderIn(error) }
      })
      const warm = warms.get(threadId)
      if (warm) scheduleGrace(warm)
      return
    }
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

  /**
   * A message for a thread: it waits for the scheduler, then runs. The answer comes at once; the
   * thread shows it waits (`pending` with the reason) until its turn starts.
   */
  async function run(
    documentId: string,
    record: ThreadRecord,
    author: string,
    message: OutgoingMessage,
    settings: RunSettings | undefined,
    how: RunHow
  ): Promise<{ runId?: string; queued?: true }> {
    const summarizing = warms.get(record.id)?.turn?.compacting
    if (runs.has(record.id) && (how.mode === 'queue' || summarizing)) {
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
    const channel = channelOf(documentId)
    // Refused here, while the sender can hear it, when the agent is gone.
    const { cli } = runSettingsOf(
      settings,
      record,
      await readAgent(channel, documentId, record.agent)
    )
    await requireCLI(options, cli)
    const runId = newRunId()
    const waits = (reason: WaitReason) => {
      void setState(channel, documentId, record.id, 'pending', waitReason(reason)).catch(
        () => undefined
      )
    }
    const ticket = scheduler.admit(record.id, waits, cli)
    let admitted = false
    const active: ActiveRun = {
      runId,
      documentId,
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
        // As it is now: its instructions may have been saved while this run waited.
        const agent = await readAgent(channel, documentId, record.agent)
        await begin({ documentId, record, agent, active }, author, message, settings, how)
      } catch (error) {
        await failBefore(documentId, record.id, runId, error)
      }
    })()
    return { runId }
  }

  /** Stops a thread's run, or takes it out of the line when its turn has not come. */
  async function interruptRun(id: string) {
    requests.cancel(id)
    const active = runs.get(id)
    if (active?.handle) await active.handle.interrupt()
    else active?.cancel()
  }
  return {
    async create(params: ThreadsCreateParams, who: Peer = options.peer) {
      requireEditor(params.permission)
      const channel = channelOf(params.documentId)
      const agent = await readAgent(channel, params.documentId, params.agent)
      const cli = params.settings?.cli ?? agent.runtime
      await requireCLI(options, cli)
      const now = new Date().toISOString()
      const record: ThreadRecord = {
        id: params.id,
        agent: agent.id,
        agentName: agent.name,
        anchors: params.anchors,
        title: params.title,
        state: 'pending',
        origin: params.origin,
        cli,
        settings: params.settings ?? {},
        sessions: {},
        createdBy: params.author,
        ...(params.account ? { createdByAccount: params.account } : {}),
        createdAt: now,
        updatedAt: now
      }
      if (params.page) record.page = params.page
      await channel.request('data.thread.put', { documentId: params.documentId, record })
      const { firstMessage, settings } = params
      const how = { trigger: params.trigger ?? 'user', via: params.via, who }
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

    async send(params: ThreadsSendParams, who: Peer = options.peer) {
      requireEditor(params.permission)
      const channel = channelOf(params.documentId)
      const record = await readThread(channel, params.documentId, params.id)
      // Another machine holds it, alive or silent: a silent one is taken over first (03 §2.7).
      if (!locks.mine(record.runner)) {
        throw new RPCError(RPC_ERROR.locked, 'Another machine is running this thread', {
          runner: record.runner
        })
      }
      const how = { trigger: params.trigger ?? 'user', via: params.via, mode: params.mode, who }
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
      outbox.drop(id)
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
      if (!locks.mine(record.runner)) return { ok: true }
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
      await interruptRun(id)
      return { ok: true }
    },

    /**
     * Stops every run on this machine, those waiting for their turn too, and drops the messages
     * queued after them (fork, `threads.interruptAll`): nothing starts again on its own.
     */
    async interruptAll() {
      queued.clear()
      const ids = [...runs.keys()]
      await Promise.all(ids.map(interruptRun))
      return { stopped: ids.length }
    },

    /** The person's answer to a permission box (03 §2.4 `permission.respond`). */
    respondPermission(answer: PermissionAnswer) {
      if (!requests.respond(answer))
        throw new RPCError(RPC_ERROR.badState, 'The request was already answered or timed out')
      return { ok: true }
    },

    /** Takes a thread over from a runner gone silent (03 §2.7 `threads.takeover`). */
    takeover(params: ThreadsTakeoverParams, who: Peer = options.peer) {
      return locks.takeover(channelOf(params.documentId), params, who)
    },

    /**
     * No tab has had the document open for a while (03 §2.1 `APP_GONE_MS`): its runs stop, what
     * they had not written is dropped, and their locks go once a tab is back.
     */
    appGone(documentId: string) {
      for (const warm of warms.values()) {
        if (warm.documentId !== documentId) continue
        if (warm.turn) locks.loseLock(warm, warm.turn, null, 'appGone')
        else void closeWarm(warm)
      }
      for (const active of runs.values())
        if (active.documentId === documentId && !active.handle) active.cancel()
    },

    /**
     * A tab has the document open again, in step with the room: what runs that stopped meanwhile
     * left is settled (`releaseStale`).
     */
    async tabReturned(documentId: string) {
      const channel = followingChannel(documentId)
      await locks.releaseStale(channel, documentId, (id) => runs.has(id))
      await outbox.flushDocument(documentId)
    },

    /** The skills an agent can be given (03 §2.4 `skills.list`). */
    skills: async () => ({ skills: await skills() }),

    /** The models one of this machine's CLIs offers (03 §2.4 `models.list`). */
    models: async (cli: CLIName, fresh?: boolean) => ({ models: await models.list(cli, fresh) }),

    /** The person chose the CLI of another place: what comes next runs on that one. */
    cliMoved: (cli: CLIName) => models.forget(cli),
    /** Permission boxes still open in a document, sent again to a tab that subscribes. */
    openRequests: (documentId: string) => requests.openIn(documentId),

    /** The usage limits as last reported, sent again to a tab that subscribes. */
    limits: () =>
      scheduler.limits().map(({ cli, report }) => ({
        method: 'rateLimit' as const,
        params: rateLimitParams(cli, report)
      })),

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
      outbox.close()
      await Promise.all([...warms.values()].map((warm) => closeWarm(warm)))
    }
  }
}

export type ThreadService = ReturnType<typeof createThreadService>
