import type { LocalServer } from '#threads/browser/browsers'
import type { WSLCLI } from '#threads/clis/wsl'
import type { ModelOption, PermissionMode } from '#threads/protocol/schema'

/** One line of a CLI's session file, as the CLI writes it; the threads never interpret it. */
export type SessionEntry = { type: string; uuid?: string } & Record<string, unknown>

/** Where a run's session lives: the shared transcript, reached through the app (04 §1.3). */
export interface SessionTranscript {
  /** Every line the CLI wrote so far, in order, or null for a session never written. */
  load(): Promise<SessionEntry[] | null>
  /** Lines the CLI just wrote; the transcript keeps the ones it shares. */
  append(entries: SessionEntry[]): Promise<void>
}

/** An MCP server reached at an address. */
export interface HTTPServer {
  url: string
  headers: Record<string, string>
}

/**
 * What a CLI process is started with. It lives across turns (02 §2.2, the grace period), so
 * `canUseTool`, `events` and `transcript` are the session's: the service points them at the turn
 * in progress.
 */
export interface SessionOptions {
  /** The CLI's own session ID for this thread (Claude: UUID v5 of the thread ID). */
  sessionId: string
  /** Whether the session has lines to resume from. */
  resume: boolean
  model?: string
  effort?: string
  mode: PermissionMode
  /** The CLI inside WSL to run, in place of the one here; every path is then one in WSL. */
  wsl?: WSLCLI | null
  /** The thread's working folder, as the CLI sees it. */
  cwd: string
  /** What the Companion adds to the system prompt: the thread, document, anchors, policy. */
  instructions: string
  /**
   * The OpenPencil MCP server the agent edits through, with the headers that name the thread, or
   * what the CLI starts to reach it (`relay.ts`).
   */
  mcp: HTTPServer | LocalServer | null
  /** The browser the agent looks at web pages with, or null when this machine has none. */
  browser: LocalServer | null
  /** Tools the CLI may call without asking at all: the OpenPencil tools that only read. */
  allowedTools: string[]
  /** Asked before any other tool call: the permission mode's answer, or the person's (03 §1.5). */
  canUseTool: CanUseTool
  maxTurns: number
  /** The bundled skills the agent may use, as the CLI names them (`atorie:review`). */
  skills: string[]
  transcript: SessionTranscript
  events: RunEvents
}

/** One message a turn starts with. */
export interface TurnInput {
  prompt: string
  images: { mediaType: string; data: string }[]
}

export type PermissionDecision =
  /** With `input`, the call goes through with that in place of what the agent wrote. */
  { behavior: 'allow'; input?: Record<string, unknown> } | { behavior: 'deny'; message: string }

export type CanUseTool = (
  toolName: string,
  input: Record<string, unknown>,
  options: { signal: AbortSignal; toolUseID: string }
) => Promise<PermissionDecision>

export type RunResult = { result: 'success' | 'error' | 'interrupted' | 'maxTurns'; error?: string }

/** A usage limit as the CLI reports it (03 §2.6 `rateLimit`). */
export interface RateLimitReport {
  /** `5h`, `7d`, or `7d:<model family>`. */
  window: string
  status: 'allowed' | 'allowed_warning' | 'rejected'
  /** 0..1, when the CLI says. */
  utilization?: number
  /** When it resets, as epoch milliseconds. */
  resetsAt?: number
}

/** What a run reports while it goes: text as it streams, and the tools it calls. */
export interface RunEvents {
  delta(messageId: string, kind: 'text' | 'thinking', text: string): void
  /** A piece of a `render` call's arguments, as JSON, while the agent writes them. */
  toolInput(callId: string, name: string, text: string): void
  toolCalled(callId: string, name: string, input: unknown): void
  toolResult(callId: string, ok: boolean, summary: string): void
  /** The CLI starts summarizing the conversation, on its own or asked to, or is done with it. */
  compacting(on: boolean): void
  /** What the run used, once it ends, and how full the context is after it (05 §5.5). */
  usage(report: RunUsage): void
  /** A usage limit changed (05 §3.1). */
  rateLimit(report: RateLimitReport): void
}

export interface RunUsage {
  inputTokens: number
  outputTokens: number
  costUsd: number
  /** Tokens in the context after the last turn: its input, cached or not, and its output. */
  contextUsed: number
  contextWindow: number
}

export interface RunHandle {
  readonly done: Promise<RunResult>
  interrupt(): Promise<void>
}

/** One CLI process for one thread, taking a message per turn until it is closed. */
export interface RunnerSession {
  /** Sends one message and runs the turn it starts; one turn at a time. */
  send(turn: TurnInput): RunHandle
  setModel(model: string): Promise<void>
  /** Without it, another effort takes a new process. */
  setEffort?(effort: string | undefined): Promise<void>
  setMode(mode: PermissionMode): Promise<void>
  /** Ends the process. */
  close(): Promise<void>
  /** Settles when the process has ended, closed or on its own. */
  readonly ended: Promise<void>
}

/** Runs a thread's turns with a coding-agent CLI. */
export interface Runner {
  /** Starts the CLI for a thread: at once when a person starts typing (02 §2.2), or to send. */
  open(options: SessionOptions): RunnerSession
  /** The models the CLI offers on this machine, for the composer's menu (03 §2.4 `models.list`). */
  models(wsl?: WSLCLI | null): Promise<ModelOption[]>
}
