import type { TimestampColumn } from './tables'

/** A notice for one person about something in a document's thread (fork, migration 020). */
export interface ThreadNoticeTable {
  id: string
  documentId: string
  recipientId: string
  senderId: string
  kind: 'mention' | 'question' | 'complete' | 'continued' | 'takeover'
  threadId: string
  lineUuid: string | null
  agent: string | null
  runnerName: string | null
  excerpt: string
  createdAt: TimestampColumn
  readAt: TimestampColumn | null
}

/** An image or file a document's threads hold, kept although no revision uses it (fork, 020). */
export interface ThreadAttachmentTable {
  documentId: string
  workspaceId: string
  checksum: string
  kind: 'image' | 'file' | 'tool-result' | 'run-changes'
  mediaType: string
  name: string | null
  createdBy: string
  createdAt: TimestampColumn
}

/** The fork's columns on upstream's `workspace` (migration 021), kept here beside its tables. */
export interface WorkspaceAgentColumns {
  /** When the workspace was given its first agents. */
  agentsSeededAt: TimestampColumn | null
  /** The agent a new thread in its documents starts with. */
  defaultAgent: string | null
}

/** One agent a workspace's documents share, as the app defined it (fork, migration 021). */
export interface WorkspaceAgentTable {
  workspaceId: string
  id: string
  name: string
  definition: unknown
  updatedBy: string
  updatedAt: TimestampColumn
}

/** The tables this fork adds to Cloud's database. */
export interface ThreadTables {
  threadNotice: ThreadNoticeTable
  threadAttachment: ThreadAttachmentTable
  workspaceAgent: WorkspaceAgentTable
}
