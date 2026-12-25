import { reactive } from 'vue'

import type { RunSettings } from '@open-pencil/threads/protocol'

import type { MockLine, MockToolCall } from '@/app/threads/mock/store'

/* What this tab knows of the threads beyond the shared data: what the Companion streams. */

/** A run in progress, as its notifications stream it, until its lines are in the transcript. */
export interface LiveRun {
  runId: string
  /** The page on another machine streaming it (03 §4.3); none for this machine's own runs. */
  peer?: string
  text: string
  tools: (MockToolCall & { callId: string })[]
  startedAt: number
}

export const live = reactive({
  documentId: null as string | null,
  runs: new Map<string, LiveRun>(),
  /** How long each finished run took, shown under its reply (05 §6). */
  durations: new Map<string, number>(),
  /**
   * Messages sent and not yet in the transcript: the CLI writes a message only once it starts,
   * seconds later, and until then it shows from here, so sending never looks lost.
   */
  sending: new Map<string, MockLine>(),
  /**
   * Threads a message was sent in from here whose run has not started: when the Companion took it
   * (ms), or 0 until it has. The agent's CLI may take seconds to come up.
   */
  starting: new Map<string, number>(),
  /** Runs of messages being taken back (`takeback.ts`): nothing of them shows while they stop. */
  hiddenRuns: new Set<string>(),
  /** Permission boxes open on this machine, oldest first, by thread (05 §4.7). */
  permissions: new Map<string, LivePermission[]>(),
  /** Model, effort and mode chosen in a composer, sent with the thread's next message. */
  choices: new Map<string, RunSettings>(),
  /** The last event of each document this tab saw, to subscribe again from (03 §2.4 `since`). */
  cursors: new Map<string, number>()
})

/** The Companion was lost, and with it whatever it said was going on. */
export function forgetGoing(): void {
  live.runs.clear()
  live.permissions.clear()
  live.starting.clear()
}

/** A tool call waiting for the person: what it is, and when it is denied on its own. */
export interface LivePermission {
  requestId: string
  toolName: string
  input: Record<string, unknown>
  deadline: number
}
