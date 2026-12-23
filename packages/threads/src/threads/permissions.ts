import native, { posix } from 'node:path'

import type { PermissionMode, ThreadNotification } from '#threads/protocol/schema'
import type { ThreadsStore } from '#threads/store/db'

import { randomHex } from '@open-pencil/std/random'

/** The prefix Claude Code gives the OpenPencil MCP server's tools. */
export const OPENPENCIL_PREFIX = 'mcp__openpencil__'
/** Asked in every mode, even Auto: they run code, or close or overwrite the file (02 §2.10). */
export const ALWAYS_ASK = new Set(['eval', 'close_document', 'save_document'])
/** How long a permission box waits before it denies on its own (05 §4.7). */
export const PERMISSION_TIMEOUT_MS = 60_000

/** Built-in tools the agent has, and whether each only reads. All stay in the working folder. */
const FILE_TOOLS: Record<string, 'read' | 'write'> = {
  Read: 'read',
  Glob: 'read',
  Grep: 'read',
  Write: 'write',
  Edit: 'write'
}
/**
 * When the MCP server could not say which of its tools only read: names that do by convention.
 * Anything else counts as an edit, so a mistake here asks once too often, never once too few.
 */
const READ_PREFIXES = ['get_', 'list_', 'find_', 'search_', 'describe_', 'inspect_', 'export_']

export type Verdict =
  | { behavior: 'allow' }
  | { behavior: 'deny'; message: string }
  | { behavior: 'ask' }

export interface PermissionContext {
  mode: PermissionMode
  /** The thread's working folder; built-in file tools stay inside it (03 §1.5). */
  cwd: string
  /** The OpenPencil tools that only read, by bare name, or null when the server did not say. */
  readOnly: ReadonlySet<string> | null
  /** Tools the person allowed for the rest of this thread on this machine. */
  remembered: ReadonlySet<string>
}

function readsOnly(tool: string, readOnly: ReadonlySet<string> | null): boolean {
  if (ALWAYS_ASK.has(tool)) return false
  if (readOnly) return readOnly.has(tool)
  return READ_PREFIXES.some((prefix) => tool.startsWith(prefix))
}

function inside(folder: string, path: string): boolean {
  // A folder of WSL's has paths of its own kind, on a Companion on Windows, whose own are not in it.
  if (folder.startsWith('/') && /^[a-z]:[\\/]/i.test(path)) return false
  const { relative, resolve, isAbsolute } = folder.startsWith('/') ? posix : native
  const from = relative(folder, resolve(folder, path))
  return from === '' || (!from.startsWith('..') && !isAbsolute(from))
}

/** The path a built-in file tool's input names, if any (Glob and Grep default to the folder). */
function pathOf(input: Record<string, unknown>): string | null {
  for (const field of ['file_path', 'path', 'notebook_path']) {
    const value = input[field]
    if (typeof value === 'string' && value) return value
  }
  return null
}

const PLAN_ONLY =
  'Plan mode: do not edit the document. Describe the changes you would make instead, and the person will switch modes to have you make them.'

/**
 * What a thread's permission mode says about one tool call (03 §1.5): allow it, deny it, or ask
 * the person. Auto lets design tools through and asks for the rest; Ask asks for every edit;
 * Plan reads only. `eval`, `close_document` and `save_document` are asked for in every mode.
 */
export function decide(
  toolName: string,
  input: Record<string, unknown>,
  context: PermissionContext
): Verdict {
  if (toolName.startsWith(OPENPENCIL_PREFIX)) {
    const tool = toolName.slice(OPENPENCIL_PREFIX.length)
    if (readsOnly(tool, context.readOnly)) return { behavior: 'allow' }
    if (context.mode === 'plan') return { behavior: 'deny', message: PLAN_ONLY }
    if (context.remembered.has(toolName)) return { behavior: 'allow' }
    if (context.mode === 'auto' && !ALWAYS_ASK.has(tool)) return { behavior: 'allow' }
    return { behavior: 'ask' }
  }
  // Reading one of the agent's skills; which ones it has is the CLI's to enforce.
  if (toolName === 'Skill') return { behavior: 'allow' }
  if (toolName === 'Artifact') return decideArtifact(input, context.cwd)
  const access = FILE_TOOLS[toolName]
  if (access) {
    const path = pathOf(input)
    if (path && !inside(context.cwd, path))
      return {
        behavior: 'deny',
        message: `Files outside the thread's working folder (${context.cwd}) are off limits.`
      }
    if (access === 'write' && context.mode === 'plan')
      return { behavior: 'deny', message: PLAN_ONLY }
    return { behavior: 'allow' }
  }
  return { behavior: 'deny', message: `${toolName} is not available to a thread's agent.` }
}

/**
 * Claude Code's `Artifact` tool also publishes, shares and deletes pages of the person's account:
 * an agent only reads one it was given the link of. Listing them would put the names of all the
 * person's pages into a conversation others may see.
 */
function decideArtifact(input: Record<string, unknown>, cwd: string): Verdict {
  if (input.action !== 'read' || typeof input.url !== 'string')
    return {
      behavior: 'deny',
      message: 'Only reading an artifact by its link is allowed: action "read" with `url`.'
    }
  if (typeof input.out_dir === 'string' && !inside(cwd, input.out_dir))
    return { behavior: 'deny', message: `Save it inside the thread's working folder (${cwd}).` }
  return { behavior: 'allow' }
}

/** A tool's name as the person sees it, without the server it is from. */
export function shortToolName(toolName: string): string {
  return toolName.replace(OPENPENCIL_PREFIX, '').replace(/^mcp__browser__agent_/, '')
}

/** How a request ended: the person's answer, or no answer. */
export interface PermissionOutcome {
  behavior: 'allow' | 'deny'
  by: 'person' | 'timeout' | 'interrupted'
  message?: string
  remember?: 'once' | 'thread'
}

export interface PermissionAnswer {
  requestId: string
  behavior: 'allow' | 'deny'
  message?: string
  remember?: 'once' | 'thread'
}

type RequestNotification = Extract<ThreadNotification, { method: 'permission.request' }>

interface Pending {
  at: { documentId: string; threadId: string; runId: string }
  /** As it was sent, to send again to a tab that opens later. */
  request: RequestNotification
  settle(outcome: PermissionOutcome): void
}

/**
 * Permission requests waiting for the person (03 §2.6 `permission.request`): each is sent to the
 * tabs and denied on its own when its deadline passes or its run stops. Only this machine's tabs
 * hear of them: only the machine running a thread can answer for it (01 FR-H09).
 */
export function permissionRequests(options: {
  broadcast(notification: ThreadNotification): void
  timeoutMs?: number
}) {
  const timeoutMs = options.timeoutMs ?? PERMISSION_TIMEOUT_MS
  const pending = new Map<string, Pending>()

  const waitingIn = (threadId: string) =>
    [...pending.values()].filter((entry) => entry.at.threadId === threadId).length

  return {
    /** Asks the person about one tool call; settles with their answer or a denial. */
    ask(
      at: Pending['at'],
      toolName: string,
      input: Record<string, unknown>,
      signal?: AbortSignal
    ): Promise<PermissionOutcome> {
      const requestId = `q_${randomHex(4)}`
      const deadline = new Date(Date.now() + timeoutMs).toISOString()
      return new Promise<PermissionOutcome>((resolveOutcome) => {
        const settle = (outcome: PermissionOutcome) => {
          if (!pending.delete(requestId)) return
          clearTimeout(timer)
          signal?.removeEventListener('abort', onAbort)
          options.broadcast({
            method: 'permission.resolved',
            params: {
              ...at,
              requestId,
              behavior: outcome.behavior,
              by: outcome.by,
              ...(outcome.remember ? { remember: outcome.remember } : {})
            }
          })
          if (waitingIn(at.threadId) === 0)
            options.broadcast({ method: 'awaiting.changed', params: { ...at, waiting: false } })
          resolveOutcome(outcome)
        }
        const onAbort = () => settle({ behavior: 'deny', by: 'interrupted' })
        const request: RequestNotification = {
          method: 'permission.request',
          params: { ...at, requestId, toolName, input, deadline }
        }
        pending.set(requestId, { at, request, settle })
        const timer = setTimeout(() => settle({ behavior: 'deny', by: 'timeout' }), timeoutMs)
        signal?.addEventListener('abort', onAbort, { once: true })
        options.broadcast(request)
        options.broadcast({
          method: 'awaiting.changed',
          params: { ...at, waiting: true, kind: 'permission' }
        })
        if (signal?.aborted) onAbort()
      })
    },

    /** The person's answer; false when the request is already gone (answered or timed out). */
    respond(answer: PermissionAnswer): boolean {
      const entry = pending.get(answer.requestId)
      if (!entry) return false
      entry.settle({
        behavior: answer.behavior,
        by: 'person',
        message: answer.message,
        remember: answer.remember
      })
      return true
    },

    /** Denies every request a thread's run still waits on, as when the run stops. */
    cancel(threadId: string) {
      for (const entry of pending.values())
        if (entry.at.threadId === threadId) entry.settle({ behavior: 'deny', by: 'interrupted' })
    },

    /** How many requests a thread waits on. */
    waitingIn,

    /** The requests still open in a document, for a tab that opens while they wait. */
    openIn: (documentId: string) =>
      [...pending.values()]
        .filter((entry) => entry.at.documentId === documentId)
        .map((entry) => entry.request)
  }
}

export type PermissionRequests = ReturnType<typeof permissionRequests>

/** What the agent is told when a call it wanted did not go through. */
export function denialMessage(outcome: PermissionOutcome, toolName: string): string {
  if (outcome.by === 'timeout')
    return `Nobody answered the permission request for ${toolName} within a minute, so it was denied. Say in your reply what you wanted to do and why.`
  if (outcome.by === 'interrupted') return 'The run was stopped.'
  const reason = outcome.message ? ` They said: ${outcome.message}` : ''
  return `The person denied ${toolName}.${reason} Do not retry it; continue without it or ask.`
}

/**
 * Tools allowed for the rest of a thread, on this machine only (03 §2.4 `remember: 'thread'`):
 * read from the store the first time a thread is asked about, and kept there.
 */
export function rememberedTools(store: ThreadsStore | undefined) {
  const remembered = new Map<string, Set<string>>()
  const rememberedFor = (threadId: string) => {
    let tools = remembered.get(threadId)
    if (!tools) {
      tools = new Set(store?.remembered.list(threadId))
      remembered.set(threadId, tools)
    }
    return tools
  }
  const remember = (threadId: string, toolName: string) => {
    rememberedFor(threadId).add(toolName)
    store?.remembered.add(threadId, toolName)
  }
  return { rememberedFor, remember }
}
