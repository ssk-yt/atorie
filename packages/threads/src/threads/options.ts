import type { Browsers } from '#threads/browser/browsers'
import type { WSLCLI } from '#threads/clis/wsl'
import { RPC_ERROR, RPCError } from '#threads/protocol/errors'
import type { CLIStatus } from '#threads/protocol/hello/schema'
import { CLI_LABELS, type CLIName, type ThreadNotification } from '#threads/protocol/schema'
import type { Runner } from '#threads/runners/types'
import type { ThreadsStore } from '#threads/store/db'

import type { DocumentChannel } from './context'
import type { Scheduler } from './scheduler'

/**
 * How long a thread's CLI stays up after a turn, waiting for the next message (02 §2.2): its
 * window on screen, off screen or folded, or closed. While its composer has the focus, it stays.
 */
export const GRACE_MS = { visible: 5 * 60_000, hidden: 2 * 60_000, closed: 30_000 }

export interface ThreadServiceOptions {
  /** Claude Code's. */
  runner: Runner
  /** The other CLIs', for the threads that run on them. */
  runners?: Partial<Record<CLIName, Runner>>
  /** The tab that writes a document's shared data (03 §2.1), or null when none is open. */
  channel(documentId: string): DocumentChannel | null
  /** Sends a notification to every connected tab, with its number in the event log if kept. */
  broadcast(notification: ThreadNotification, seq?: number): void
  /** Root of the threads' working folders. */
  workRoot: string
  /** The OpenPencil MCP server the agents edit through, or null when there is none. */
  mcp: { url: string; token: string | null } | null
  /** What the agents look at web pages with, or null when this machine has no agent-browser. */
  browsers?: Browsers | null
  /** Who asks, as the lock names a run's runner, when a call does not say (03 §2.7). */
  peer: { peer: string; user: string }
  /**
   * Whether a lock's peer is one of this machine's pages, now or earlier: its runs are this
   * Companion's. Without it, only `peer` is.
   */
  ownsPeer?(peer: string): boolean
  /**
   * A tab with the document open, once one is: a run whose tab left waits here for another
   * (03 §2.1). It rejects once the document's app has been gone too long. Without it, a run with
   * no tab fails at once.
   */
  awaitChannel?(documentId: string): Promise<DocumentChannel>
  /**
   * The document's tab said its threads are not in step with the room (`-32014`): what waits on it
   * waits for a tab back in step, as for one that left.
   */
  outOfStep?(documentId: string): void
  /** Whether a tab has the document open but is out of step now. */
  catchingUp?: (documentId: string) => boolean
  /** How long a runner must be silent before its thread may be taken over; tests shorten it. */
  takeoverAfterMs?: number
  /** How long a takeover waits for the room to sync; tests shorten it. */
  lockSettleMs?: number
  /** The OpenPencil tools that only read (the MCP server's `readOnlyHint`), or null if unknown. */
  readOnlyTools?: () => Promise<ReadonlySet<string> | null>
  /** How long a permission box waits; 60 seconds unless a test shortens it. */
  permissionTimeoutMs?: number
  /** Who may start when; tests give their own. */
  scheduler?: Scheduler
  /** How long a CLI stays up after a turn; tests shorten it. */
  grace?: Partial<typeof GRACE_MS>
  /** The waits between tries of a transcript write the tab failed, in ms; tests shorten them. */
  writeRetryMs?: readonly number[]
  /** How often lines left over from a run are tried again, in ms; tests shorten it. */
  writeLaterMs?: number
  /** How long a conversation may grow before its CLI summarizes it, in bytes; tests shorten it. */
  compactOverBytes?: number
  /** This machine's own record (06 §3): settings, what was allowed, processes, events. */
  store?: ThreadsStore
  /**
   * Whether a CLI is here and logged in, looked at again when it was not: a run needs it
   * (03 §2.3 `-32004`). Without it, the runner is trusted.
   */
  cliStatus?: (cli: CLIName) => Promise<CLIStatus>
  /** The CLI inside WSL that threads run on, or null for the one here (`clis/places.ts`). */
  wslCLI?: (cli: CLIName) => Promise<WSLCLI | null>
  /** This program where it stays, which a CLI inside WSL starts to reach `mcp` (`relay.ts`). */
  relayProgram?: () => string
  /** A CLI's version now, which changes as the person updates it: its models are asked again. */
  cliVersion?: (cli: CLIName) => Promise<string | null>
}

/** What runs a CLI's turns. */
export function runnerFor(
  options: Pick<ThreadServiceOptions, 'runner' | 'runners'>,
  cli: CLIName
): Runner {
  const runner = cli === 'claude' ? options.runner : options.runners?.[cli]
  if (runner) return runner
  throw new RPCError(RPC_ERROR.cliMissing, `This Companion does not run ${CLI_LABELS[cli]}`, {
    cli,
    loggedIn: false
  })
}

/** Refuses before anything is written when a run's CLI is missing or logged out (03 §2.3). */
export async function requireCLI(
  options: Pick<ThreadServiceOptions, 'runner' | 'runners' | 'cliStatus'>,
  cli: CLIName
) {
  runnerFor(options, cli)
  const status = await options.cliStatus?.(cli)
  if (!status || (status.found && status.loggedIn)) return
  throw new RPCError(
    RPC_ERROR.cliMissing,
    `${CLI_LABELS[cli]} is not ${status.found ? 'logged in' : 'installed'}`,
    { cli, loggedIn: status.loggedIn }
  )
}

/** Refuses someone who may only view the document (03 §2.8). */
export function requireEditor(permission: 'view' | 'edit' | undefined) {
  if (permission === 'view')
    throw new RPCError(RPC_ERROR.noEditPermission, 'Only people who may edit the document can send')
}
