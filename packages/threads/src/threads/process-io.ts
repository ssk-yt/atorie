import { BROWSER_INSTALL, BROWSER_PREFIX, type ThreadBrowser } from '#threads/browser/browsers'
import { BROWSER_DOWNLOADING } from '#threads/protocol/browser'
import { COMPACTING, LINES_WAITING } from '#threads/protocol/compaction'
import { RPC_ERROR, RPCError } from '#threads/protocol/errors'
import {
  runnerSchema,
  type CLIName,
  type OutgoingMessage,
  type PermissionMode,
  type RunTrigger,
  type ThreadNotification,
  type ThreadRecord,
  type ThreadRunner,
  type TranscriptLine,
  type Via
} from '#threads/protocol/schema'
import type {
  PermissionDecision,
  RateLimitReport,
  RunnerSession,
  RunUsage,
  SessionEntry
} from '#threads/runners/types'
import * as v from 'valibot'

import { errorMessage } from '@open-pencil/std/errors'
import { SECOND_MS, untilAborted } from '@open-pencil/std/timing'

import { offloadEntry } from './blobs'
import { nodeIdsOf, type documentIO, type DocumentChannel } from './context'
import { carriedBytes, noticeLine, shareableLines } from './lines'
import { createOutbox } from './outbox'
import { decide, denialMessage, shortToolName, type PermissionRequests } from './permissions'
import type { Records } from './records'

/** The state reason while a run waits on a permission box; the app words it (05 §4.7). */
export const PERMISSION_REASON_PREFIX = 'permission: '

/** How long the CLI waits for its lines to be written before it goes on; it drops them at 60 s. */
const WRITE_WAIT_MS = 30 * SECOND_MS

/** A turn in progress: who asked, what, and where its lines go. */
export interface Turn {
  runId: string
  /** The page that asked, which the lock names as the runner. */
  who: { peer: string; user: string }
  /** It stopped because another machine took the lock, or no tab came back (03 §2.7). */
  lost?: 'taken' | 'appGone'
  author: string
  message: OutgoingMessage
  trigger: RunTrigger
  /** Set for a message another thread's agent sent (04 §4.5). */
  via?: Via
  mode: PermissionMode
  /** The person's own line is not in the transcript yet. */
  humanPending: boolean
  /** The CLI has written the person's line, which may still wait to be shared. */
  humanWritten?: boolean
  started: number
  /** The agent has answered; its CLI now summarizes the conversation (`compaction.ts`). */
  compacting?: boolean
}

/** A thread's CLI process, kept between turns (02 §2.2). */
export interface Warm {
  threadId: string
  documentId: string
  channel: DocumentChannel
  record: ThreadRecord
  session: RunnerSession
  /** Which CLI it is of. */
  cli: CLIName
  /** What the process was started with or set to since. */
  model: string
  effort: string | undefined
  mode: PermissionMode
  /** The skills it was started with, as the CLI names them; fixed for the process's life. */
  skills: string[]
  /** The agent's instructions it was started with, the document's own among them; fixed too. */
  instructions: string
  sessionId: string
  /** Its working folder, and the same as its CLI sees it, which differs inside WSL. */
  cwd: string
  cliCwd: string
  /** What the agent looks at web pages with; null when this machine has no agent-browser. */
  browser: ThreadBrowser | null
  /** The transcript when it started; empty means no turn has run yet. */
  history: TranscriptLine[]
  turns: number
  readOnly: ReadonlySet<string> | null
  io: ReturnType<typeof documentIO>
  /** The last shared line, which the next links to (see `shareableLines`). */
  tip: string | null
  /** Bytes of conversation the CLI goes on from (`carriedBytes`). */
  carried: number
  /** Summarizing did not help: not tried again in this process. */
  compactFailed?: boolean
  turn: Turn | null
  /** The run of the turn before, whose lines may still come after it ended. */
  lastRun?: string
  /** Lines the CLI wrote before its first turn, as it starts: they belong to that turn. */
  early: SessionEntry[]
  /** The lines still being written to the shared transcript, in order (`append`). */
  writing: Promise<void>
  grace: ReturnType<typeof setTimeout> | null
  closed: boolean
}

/**
 * What a thread's process does, as the tabs and the transcript get it: the lines it writes, the
 * text and tools it streams, what it used, and the tool calls it asks to make.
 */
export function createProcessIO(options: {
  broadcast: (notification: ThreadNotification) => void
  records: Records
  /** Whether the turn still holds its thread's lock; a turn that lost it stops (03 §2.7). */
  holdsLock(warm: Warm): Promise<boolean>
  /** The app refused the turn's write: the lock is someone else's now (`by`), or no one's. */
  lockLost(warm: Warm, by: ThreadRunner | null): void
  requests: PermissionRequests
  /** Tools allowed for the rest of a thread on this machine (03 §2.4 `remember: 'thread'`). */
  rememberedIn(threadId: string): ReadonlySet<string>
  remember(threadId: string, toolName: string): void
  noteLimit(cli: CLIName, report: RateLimitReport): void
  /** Whether no other machine holds the lock. */
  mine: (runner: ThreadRunner | undefined) => boolean
  /** Whether a run of the thread is going. */
  running: (threadId: string) => boolean
  writeRetryMs?: readonly number[]
  writeLaterMs?: number
}) {
  const { patch, readThread, setState } = options.records
  const { requests, rememberedIn } = options
  /** Where lines wait until the tab has written them. */
  const outbox = createOutbox({
    records: options.records,
    mine: options.mine,
    running: options.running,
    broadcast: options.broadcast,
    log,
    retryMs: options.writeRetryMs,
    laterMs: options.writeLaterMs,
    caughtUp: (documentId, threadId) => {
      void noteCaughtUp(documentId, threadId).catch(() => undefined)
    }
  })

  /** The thread no longer says that some of its conversation waits to be written. */
  async function noteCaughtUp(documentId: string, threadId: string) {
    const channel = options.records.followingChannel(documentId)
    const { state, stateReason } = await readThread(channel, documentId, threadId)
    if (stateReason !== LINES_WAITING || options.running(threadId)) return
    await setState(channel, documentId, threadId, state)
  }

  /** Adds up what the thread's runs used and shows how full its context is (05 §5.5). */
  function recordUsage(warm: Warm, runId: string, report: RunUsage) {
    const before = warm.record.usage ?? { inputTokens: 0, outputTokens: 0, costUsd: 0, runs: 0 }
    const usage = {
      inputTokens: before.inputTokens + report.inputTokens,
      outputTokens: before.outputTokens + report.outputTokens,
      costUsd: before.costUsd + report.costUsd,
      // Summarizing the conversation is part of the run it ends.
      runs: before.runs + (warm.turn?.compacting ? 0 : 1),
      contextUsed: report.contextUsed,
      contextWindow: report.contextWindow
    }
    warm.record = { ...warm.record, usage }
    const { documentId, threadId } = warm
    options.broadcast({
      method: 'context.usage',
      params: {
        documentId,
        threadId,
        runId,
        used: report.contextUsed,
        window: report.contextWindow,
        costUsd: usage.costUsd
      }
    })
    void patch(warm.channel, documentId, threadId, { usage }, { run: runId }).catch(() => undefined)
  }

  /** Says in the conversation that the run uses another model than the thread's (03 §2.4). */
  async function noteFallback(warm: Warm, runId: string, from: string) {
    const line = noticeLine(warm.cli, runId, { kind: 'modelFallback', from, to: warm.model })
    const { documentId, threadId } = warm
    await warm.channel.request('data.lines.append', {
      documentId,
      threadId,
      lines: [line],
      run: runId
    })
    options.broadcast({
      method: 'message.completed',
      params: { documentId, threadId, runId, line }
    })
  }

  /**
   * One tool call's permission (03 §1.5): the mode decides, or the person does through a box
   * while the thread shows it waits on them.
   */
  async function permit(
    warm: Warm,
    toolName: string,
    input: Record<string, unknown>,
    signal: AbortSignal
  ): Promise<PermissionDecision> {
    const turn = warm.turn
    if (!turn) return { behavior: 'deny', message: 'No turn is running.' }
    if (!(await options.holdsLock(warm)))
      return { behavior: 'deny', message: 'Another machine took this thread over.' }
    const { threadId } = warm
    if (warm.browser && toolName.startsWith(BROWSER_PREFIX)) {
      return permitBrowser(warm, warm.browser, turn, toolName, input, signal)
    }
    const verdict = decide(toolName, input, {
      mode: turn.mode,
      cwd: warm.cliCwd,
      readOnly: warm.readOnly,
      remembered: rememberedIn(threadId)
    })
    return verdict.behavior === 'ask' ? askPerson(warm, turn, toolName, input, signal) : verdict
  }

  /**
   * A call of the thread's browser. Looking at a page changes nothing in the document, so every
   * mode may; the person is asked before a browser is downloaded, and about local addresses.
   */
  async function permitBrowser(
    warm: Warm,
    browser: ThreadBrowser,
    turn: Turn,
    toolName: string,
    input: Record<string, unknown>,
    signal: AbortSignal
  ): Promise<PermissionDecision> {
    const { channel, documentId, threadId } = warm
    const run = { run: turn.runId }
    for (;;) {
      const verdict = await browser.decide(toolName.slice(BROWSER_PREFIX.length), input)
      if (verdict.behavior !== 'ask') return verdict
      const answer = await askPerson(warm, turn, verdict.tool, verdict.input, signal)
      if (answer.behavior === 'deny') return answer
      const downloads = verdict.tool === BROWSER_INSTALL
      const shown = (reason?: string) =>
        setState(channel, documentId, threadId, 'active', reason, run).catch(() => undefined)
      if (downloads) await shown(BROWSER_DOWNLOADING)
      try {
        // A stopped run leaves the download to finish: the next page finds the browser there.
        await untilAborted(Promise.resolve(verdict.granted()), signal)
      } catch (error) {
        if (signal.aborted) return { behavior: 'deny', message: 'The run was stopped.' }
        return {
          behavior: 'deny',
          message: `The browser could not be downloaded: ${errorMessage(error)}. Tell the person; installing Google Chrome themselves works too.`
        }
      } finally {
        if (downloads && warm.turn === turn) await shown()
      }
    }
  }

  /** Asks the person about a call through a box, while the thread shows it waits on them. */
  async function askPerson(
    warm: Warm,
    turn: Turn,
    toolName: string,
    input: Record<string, unknown>,
    signal: AbortSignal
  ): Promise<PermissionDecision> {
    const { channel, documentId, threadId } = warm
    const tool = shortToolName(toolName)
    const reason = PERMISSION_REASON_PREFIX + tool
    const runId = turn.runId
    await setState(channel, documentId, threadId, 'awaitingInput', reason, { run: runId }).catch(
      () => undefined
    )
    const outcome = await requests.ask({ documentId, threadId, runId }, toolName, input, signal)
    // Back to work once nothing else in this run waits on the person.
    if (requests.waitingIn(threadId) === 0 && warm.turn?.runId === runId)
      await setState(channel, documentId, threadId, 'active', undefined, { run: runId }).catch(
        () => undefined
      )
    if (outcome.behavior === 'deny')
      return { behavior: 'deny', message: denialMessage(outcome, tool) }
    if (outcome.remember === 'thread') options.remember(threadId, toolName)
    return { behavior: 'allow' }
  }

  /** The entry with its images and large results out, or as it is while the tab takes none. */
  async function offloaded(warm: Warm, entry: SessionEntry): Promise<SessionEntry> {
    try {
      return (await offloadEntry(entry, warm.io.blobs)).entry
    } catch (error) {
      log(warm.threadId, `could not move a line's images out: ${String(error)}`)
      return entry
    }
  }

  /**
   * Lines the CLI wrote: shared with the turn they belong to, images and large results out. Those
   * that come with no turn running are the turn's before, and are shared at once: kept for the
   * next one, a reply would stay unseen until the person writes again.
   */
  async function written(warm: Warm, entries: SessionEntry[]) {
    const kept: SessionEntry[] = []
    for (const entry of entries) kept.push(await offloaded(warm, entry))
    const { turn, documentId, threadId } = warm
    const runId = turn?.runId ?? warm.lastRun
    if (runId === undefined) {
      for (const entry of kept) warm.early.push(entry)
      return
    }
    const context = { cli: warm.cli, runId, tip: warm.tip }
    const shared = shareableLines(
      kept,
      turn && !turn.humanWritten
        ? { ...context, author: turn.author, attachments: turn.message, via: turn.via }
        : context
    )
    warm.tip = shared.tip
    const { lines } = shared
    // Lines of a turn that lost its lock are not shared: the thread goes on elsewhere.
    if (lines.length === 0 || turn?.lost) return
    if (turn && lines.some((line) => line.author !== undefined)) turn.humanWritten = true
    warm.carried = carriedBytes(lines, warm.carried)
    outbox.put(documentId, threadId, lines)
    if (turn) await shareTurn(warm, turn)
    else await outbox.flushLater(threadId)
  }

  /** Writes what waits of the thread, while the turn holds its lock. */
  async function shareTurn(warm: Warm, turn: Turn) {
    const { threadId } = warm
    try {
      // The app takes them only while this run holds the lock, as the room is when it writes.
      await outbox.flush(threadId, turn.runId, (lines) => {
        if (lines.some((line) => line.runId === turn.runId && line.author !== undefined))
          turn.humanPending = false
      })
    } catch (error) {
      if (!(error instanceof RPCError) || error.code !== RPC_ERROR.locked) throw error
      const held = v.safeParse(v.object({ runner: runnerSchema }), error.data)
      options.lockLost(warm, held.success ? held.output.runner : null)
    }
  }

  /**
   * Takes lines the CLI wrote, in order. The CLI gives up on lines not taken within a minute and
   * drops them, so while the tab that writes them is away it is let go on before that, and the
   * turn ends only once they are written (`Warm.writing`) or have been tried for a while. They are
   * never given back to the CLI as failed: the outbox keeps them, and would hold them twice.
   */
  function append(warm: Warm, entries: SessionEntry[]): Promise<void> {
    warm.writing = warm.writing
      .then(() => written(warm, entries))
      .catch((error: unknown) => log(warm.threadId, `lines wait to be shared: ${String(error)}`))
    const waited = Promise.withResolvers<undefined>()
    const timer = setTimeout(() => waited.resolve(undefined), WRITE_WAIT_MS)
    return Promise.race([warm.writing, waited.promise]).finally(() => clearTimeout(timer))
  }

  /** What a process reports, sent to the tabs as the turn in progress's. */
  function eventsFor(warm: Warm) {
    const { documentId, threadId } = warm
    const forTurn = (send: (runId: string) => void) => {
      if (warm.turn) send(warm.turn.runId)
    }
    return {
      delta: (messageId: string, kind: 'text' | 'thinking', text: string) => {
        forTurn((runId) =>
          options.broadcast({
            method: 'message.delta',
            params: { documentId, threadId, runId, messageId, kind, text }
          })
        )
      },
      toolInput: (callId: string, name: string, text: string) =>
        forTurn((runId) =>
          options.broadcast({
            method: 'tool.input',
            params: { documentId, threadId, runId, callId, name, text }
          })
        ),
      toolCalled: (callId: string, name: string, input: unknown) =>
        forTurn((runId) =>
          options.broadcast({
            method: 'tool.called',
            params: { documentId, threadId, runId, callId, name, input, nodeIds: nodeIdsOf(input) }
          })
        ),
      toolResult: (callId: string, ok: boolean, summary: string) =>
        forTurn((runId) =>
          options.broadcast({
            method: 'tool.result',
            params: { documentId, threadId, runId, callId, ok, summary }
          })
        ),
      compacting: (on: boolean) =>
        forTurn((runId) => {
          const reason = on ? COMPACTING : undefined
          void setState(warm.channel, documentId, threadId, 'active', reason, { run: runId }).catch(
            () => undefined
          )
        }),
      usage: (report: RunUsage) => forTurn((runId) => recordUsage(warm, runId, report)),
      rateLimit: (report: RateLimitReport) => options.noteLimit(warm.cli, report)
    }
  }

  return { recordUsage, noteFallback, permit, written, append, eventsFor, outbox }
}

/** What the Companion's log says about a thread's processes, to see the grace period work. */
export function log(threadId: string, text: string) {
  process.stderr.write(`[threads] ${new Date().toISOString().slice(11, 23)} ${threadId}: ${text}\n`)
}

export type ProcessIO = ReturnType<typeof createProcessIO>
