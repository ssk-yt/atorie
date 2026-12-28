import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'

import type { LocalServer } from '#threads/browser/browsers'
import {
  transcriptLineSchema,
  type AgentDef,
  type CLIName,
  type RunSettings,
  type ThreadRecord
} from '#threads/protocol/schema'
import { runSettingsOf } from '#threads/protocol/settings'
import { relayTo } from '#threads/relay'
import type { RateLimitReport } from '#threads/runners/types'
import * as v from 'valibot'

import { restoreEntry } from './blobs'
import { anchorImages, documentIO, instructionsFor, mcpFor, type DocumentChannel } from './context'
import { claudeSessionId } from './ids'
import { carriedBytes, chainTip, sessionEntries } from './lines'
import type { createModels } from './models'
import { GRACE_MS, runnerFor, type ThreadServiceOptions } from './options'
import { ALWAYS_ASK, OPENPENCIL_PREFIX } from './permissions'
import { log, type ProcessIO, type Warm } from './process-io'
import { cliSkillNames, type SkillInfo } from './skills'

const linesSchema = v.object({ lines: v.array(transcriptLineSchema) })

/**
 * The threads' CLI processes (02 §2.2): started for a message or as someone types, resumed from
 * the shared transcript, brought in line with the settings, and kept for a while after a turn,
 * for as long as the thread's window says.
 */
export function createWarms(deps: {
  options: ThreadServiceOptions
  /** The document's data, through whichever tab has it open when asked. */
  channel(documentId: string): DocumentChannel
  io: Pick<ProcessIO, 'permit' | 'append' | 'eventsFor'>
  runModel: ReturnType<typeof createModels>['pick']
  skills(): Promise<SkillInfo[]>
  noteLimit(cli: CLIName, report: RateLimitReport): void
}) {
  const { options } = deps
  const store = options.store
  const warms = new Map<string, Warm>()
  const focus = new Map<string, { open: boolean; visible: boolean; focused: boolean }>()
  const grace = { ...GRACE_MS, ...options.grace }
  /** CLIs starting now, so typing and sending at once start one, not two that both stay up. */
  const opening = new Map<string, Promise<Warm>>()

  /** Starts a thread's CLI, or joins the start already under way for it. */
  async function openWarm(
    documentId: string,
    record: ThreadRecord,
    agent: AgentDef,
    settings: RunSettings | undefined
  ): Promise<Warm> {
    const pending = opening.get(record.id)
    if (pending) return pending
    const started = startWarm(documentId, record, agent, settings)
    opening.set(record.id, started)
    try {
      return await started
    } finally {
      opening.delete(record.id)
    }
  }

  /** The CLI's place, and the thread's folder and servers as it reaches them from there. */
  async function reachFrom(cli: CLIName, threadId: string, cwd: string, page: LocalServer | null) {
    const wsl = (await options.wslCLI?.(cli)) ?? null
    const mcp = options.mcp ? mcpFor(options.mcp, threadId) : null
    if (!wsl) return { wsl, cwd, mcp, browser: page }
    const relay = mcp && relayTo(mcp, options.relayProgram?.() ?? process.execPath)
    return {
      wsl,
      cwd: wsl.pathOf(cwd),
      mcp: relay && wsl.server(relay),
      browser: page && wsl.server(page)
    }
  }

  /** Starts a thread's CLI, resuming its session from the shared transcript. */
  async function startWarm(
    documentId: string,
    record: ThreadRecord,
    agent: AgentDef,
    settings: RunSettings | undefined
  ): Promise<Warm> {
    const channel = deps.channel(documentId)
    const cwd = join(options.workRoot, documentId.replaceAll(/[^\w-]/g, '_'), record.id)
    await mkdir(cwd, { recursive: true })
    const loaded = v.safeParse(
      linesSchema,
      await channel.request('data.lines.load', { documentId, threadId: record.id })
    )
    // What the CLI wrote before; the Companion's notices are not part of its session.
    const history = (loaded.success ? loaded.output.lines : []).filter((line) => !line.notice)
    // A thread whose every exchange was taken back starts over: its old session is still the
    // CLI's, which refuses to start a new one under the same ID.
    const sessionId =
      history.length === 0 && record.sessions.claude
        ? crypto.randomUUID()
        : (record.sessions.claude?.id ?? (await claudeSessionId(record.id)))
    const wanted = runSettingsOf(settings, record, agent)
    const { cli } = wanted
    const { model, effort } = await deps.runModel(cli, wanted.model, wanted.effort)
    const readOnly = (await options.readOnlyTools?.()) ?? null
    const browser = (await options.browsers?.forThread(record.id, cwd)) ?? null
    const io = documentIO(channel, documentId)
    const reach = await reachFrom(cli, record.id, cwd, browser?.server ?? null)
    const skills = cliSkillNames(agent.skills, await deps.skills())
    const warm: Warm = {
      threadId: record.id,
      documentId,
      channel,
      record,
      cli,
      model,
      effort,
      mode: wanted.mode,
      skills,
      instructions: agent.instructions,
      sessionId,
      cwd,
      cliCwd: reach.cwd,
      browser,
      history,
      turns: 0,
      readOnly,
      io,
      tip: chainTip(history),
      carried: carriedBytes(history),
      turn: null,
      early: [],
      writing: Promise.resolve(),
      grace: null,
      closed: false,
      session: runnerFor(options, cli).open({
        sessionId,
        resume: history.length > 0,
        model: model || undefined,
        effort,
        mode: wanted.mode,
        ...reach,
        instructions: instructionsFor(record, agent, cli, {
          browser: browser !== null,
          windowsFolder: reach.wsl && { cwd, seenAs: reach.cwd }
        }),
        allowedTools: [...(readOnly ?? [])]
          .filter((tool) => !ALWAYS_ASK.has(tool))
          .map((tool) => OPENPENCIL_PREFIX + tool),
        canUseTool: (toolName, input, { signal }) => deps.io.permit(warm, toolName, input, signal),
        maxTurns: agent.maxTurns,
        skills,
        transcript: {
          load: async () =>
            history.length > 0
              ? Promise.all(sessionEntries(history).map((entry) => restoreEntry(entry, io.blobs)))
              : null,
          append: (entries) => deps.io.append(warm, entries)
        },
        events: {
          delta: (...args) => events.delta(...args),
          toolInput: (...args) => events.toolInput(...args),
          toolCalled: (...args) => events.toolCalled(...args),
          toolResult: (...args) => events.toolResult(...args),
          compacting: (on) => events.compacting(on),
          usage: (report) => events.usage(report),
          rateLimit: (report) => deps.noteLimit(cli, report)
        }
      })
    }
    const events = deps.io.eventsFor(warm)
    warms.set(record.id, warm)
    store?.sessions.opened({ threadId: record.id, documentId, cli, sessionId, cwd })
    log(
      record.id,
      `${cli} started${history.length > 0 ? ', resuming' : ''} (${model}, ${effort ?? 'default'})`
    )
    // A process that ends on its own is started again for the next message.
    void (async () => {
      await warm.session.ended.catch(() => undefined)
      if (warms.get(record.id) === warm) warms.delete(record.id)
      await browser?.close()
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
   * a new one. Skills and instructions are fixed when a process starts, and for Claude Code the
   * effort, so a new one, another CLI, a skill turned on or off for the agent, or instructions saved since (the workspace's or the
   * document's) start a new one, which resumes the same conversation (fork: a thread already up
   * kept the skills and instructions it started with).
   */
  async function warmFor(
    documentId: string,
    record: ThreadRecord,
    agent: AgentDef,
    settings: RunSettings | undefined
  ): Promise<{ warm: Warm; fallbackFrom: string | null }> {
    const wanted = runSettingsOf(settings, record, agent)
    const { cli } = wanted
    const { model, effort, fallbackFrom } = await deps.runModel(cli, wanted.model, wanted.effort)
    // One starting as someone typed is the one to use, once it is up.
    let warm = warms.get(record.id) ?? (await opening.get(record.id)?.catch(() => undefined))
    const skills = cliSkillNames(agent.skills, await deps.skills())
    if (
      warm &&
      (warm.closed ||
        warm.documentId !== documentId ||
        warm.cli !== cli ||
        (warm.effort !== effort && !warm.session.setEffort) ||
        warm.instructions !== agent.instructions ||
        !sameSkills(warm.skills, skills))
    ) {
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
    if (warm.effort !== effort) {
      await warm.session.setEffort?.(effort)
      warm.effort = effort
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

  return { warms, focus, openWarm, closeWarm, scheduleGrace, warmFor, anchorsFor }
}

/** Whether two lists name the same skills, in any order. */
function sameSkills(a: readonly string[], b: readonly string[]): boolean {
  const had = new Set(a)
  return a.length === b.length && b.every((name) => had.has(name))
}
