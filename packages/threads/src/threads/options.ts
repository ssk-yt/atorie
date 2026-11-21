import { RPC_ERROR, RPCError } from '#threads/protocol/errors'
import type { CLIStatus, ThreadNotification } from '#threads/protocol/schema'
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
  runner: Runner
  /** The tab that writes a document's shared data (03 §2.1), or null when none is open. */
  channel(documentId: string): DocumentChannel | null
  /** Sends a notification to every connected tab, with its number in the event log if kept. */
  broadcast(notification: ThreadNotification, seq?: number): void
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
  /** Who may start when; tests give their own. */
  scheduler?: Scheduler
  /** How long a CLI stays up after a turn; tests shorten it. */
  grace?: Partial<typeof GRACE_MS>
  /** This machine's own record (06 §3): settings, what was allowed, processes, events. */
  store?: ThreadsStore
  /**
   * Whether Claude Code is here and logged in, looked at again when it was not: a run needs it
   * (03 §2.3 `-32004`). Without it, the runner is trusted.
   */
  cliStatus?: () => Promise<CLIStatus>
}

/** Refuses before anything is written when Claude Code is missing or logged out (03 §2.3). */
export async function requireCLI(cliStatus: (() => Promise<CLIStatus>) | undefined) {
  const cli = await cliStatus?.()
  if (!cli || (cli.found && cli.loggedIn)) return
  throw new RPCError(
    RPC_ERROR.cliMissing,
    cli.found ? 'Claude Code is not logged in' : 'Claude Code is not installed',
    { cli: 'claude', loggedIn: cli.loggedIn }
  )
}
