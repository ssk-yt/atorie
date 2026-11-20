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

export interface RunInput {
  /** The CLI's own session ID for this thread (Claude: UUID v5 of the thread ID). */
  sessionId: string
  /** Whether the session has lines to resume from. */
  resume: boolean
  prompt: string
  images: { mediaType: string; data: string }[]
  model?: string
  effort?: string
  mode: PermissionMode
  /** The thread's working folder. */
  cwd: string
  /** What the Companion adds to the system prompt: the thread, document, anchors, policy. */
  instructions: string
  /** The OpenPencil MCP server the agent edits through, with the headers that name the thread. */
  mcp: { url: string; headers: Record<string, string> } | null
  /** Tools the CLI may call without asking at all: the OpenPencil tools that only read. */
  allowedTools: string[]
  /** Asked before any other tool call: the permission mode's answer, or the person's (03 §1.5). */
  canUseTool: CanUseTool
  maxTurns: number
  transcript: SessionTranscript
}

export type PermissionDecision = { behavior: 'allow' } | { behavior: 'deny'; message: string }

export type CanUseTool = (
  toolName: string,
  input: Record<string, unknown>,
  options: { signal: AbortSignal; toolUseID: string }
) => Promise<PermissionDecision>

export type RunResult = { result: 'success' | 'error' | 'interrupted' | 'maxTurns'; error?: string }

/** What a run reports while it goes: text as it streams, and the tools it calls. */
export interface RunEvents {
  delta(messageId: string, kind: 'text' | 'thinking', text: string): void
  toolCalled(callId: string, name: string, input: unknown): void
  toolResult(callId: string, ok: boolean, summary: string): void
  /** What the run used, once it ends, and how full the context is after it (05 §5.5). */
  usage(report: RunUsage): void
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

/** Runs one turn of a thread with a coding-agent CLI. */
export interface Runner {
  start(input: RunInput, events: RunEvents): RunHandle
  /** The models the CLI offers on this machine, for the composer's menu (03 §2.4 `models.list`). */
  models(): Promise<ModelOption[]>
}
