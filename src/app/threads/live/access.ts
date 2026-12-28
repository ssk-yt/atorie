import type { Awareness } from 'y-protocols/awareness'
import type * as Y from 'yjs'

import type { InboxItem as CloudInboxItem, ThreadNoticePost } from '@open-pencil/cloud/contract'
import type { AgentDef } from '@open-pencil/threads/protocol'

import type { CollabAction } from '@/app/collab/transport/types'
import type { EditorStore } from '@/app/editor/active-store'
import type { StorageDocumentBinding } from '@/app/integrations/storage/types'

/** What threads read of a tab's document to tell where it is kept. */
export type ThreadsDocumentStore = Pick<EditorStore, 'graph' | 'getStorageBinding'>

/**
 * A document's threads room this page is in: how to leave, its stream of runs (03 §4.3), and
 * whether this page's copy of the threads is in step with the room (`onStep`, from false until
 * the room's server answers), with a way to ask the server again, as after the machine slept.
 */
export type ThreadsRoomLink = {
  leave: () => void
  stream: CollabAction
  onStep: (listener: (inStep: boolean) => void) => () => void
  resync: () => void
  /** Calls `listener` when the room, being full, turns this page away for good. */
  onFull: (listener: () => void) => void
  /** Where the threads' images and files are kept in Cloud (docs/06 §1.3). */
  blobs: ThreadBlobStore
  /** This person's Cloud account, which their runs and threads name for the inbox. */
  account: string | null
  /** That account's name, which this person's messages in its threads carry. */
  name: string | null
  /** Leaves inbox notices about the document's threads (03 §5.3); never rejects. */
  notify(notices: ThreadNoticePost[]): Promise<void>
  /** The people the document's threads may name, by account. */
  people(): Promise<{ id: string; name: string }[]>
}

/**
 * This person's inbox in the Cloud of the document a tab shows (05 §8): what it holds, marking it
 * read, and opening a document it names.
 */
export type ThreadsInboxSource = {
  /** The open document's ID in that Cloud, whose items are this document's. */
  documentId: string
  list(): Promise<{ items: CloudInboxItem[]; unread: number }>
  read(input: { notices?: string[]; commentThreads?: string[] } | { all: true }): Promise<void>
  open(documentId: string): Promise<void>
}

/** One image or file the threads hold, by its SHA-256 in hex, as this device keeps it. */
export type ThreadBlob = {
  sha256: string
  mediaType: string
  bytes: Uint8Array
  name?: string
  kind: 'image' | 'file' | 'tool-result' | 'run-changes'
}

/** The workspace's storage is full: the threads' images and files stay on this device. */
export class ThreadStorageFullError extends Error {
  constructor() {
    super('The workspace has no storage left for the threads’ images')
    this.name = 'ThreadStorageFullError'
  }
}

/**
 * A Cloud document's store for its threads' images and files: an editor keeps what the threads
 * add, and anyone in the room loads what they name. `store` rejects with `ThreadStorageFullError`
 * once the workspace's storage is full.
 */
export type ThreadBlobStore = {
  canStore: boolean
  store(blobs: readonly ThreadBlob[]): Promise<void>
  load(sha256: readonly string[]): Promise<ReadonlyMap<string, Uint8Array>>
}

/** What threads need to know of Cloud's documents. */
/** A workspace, as Cloud names it to threads (issue #5). */
export interface WorkspaceRef {
  serverId: string
  workspaceId: string
}

/** A workspace's agents as Cloud gives them: definitions threads read as their own. */
export interface WorkspaceAgentsState {
  ref: WorkspaceRef
  agents: unknown[]
  defaultAgent: string | null
  /** Whether the workspace was given its first agents. */
  seeded: boolean
  /** Whether this person may change them. */
  canEdit: boolean
}

/** A workspace's agents in Cloud (issue #5), kept apart from threads like the rest of Cloud. */
export interface WorkspaceAgentsCloud {
  /** The agents of the workspace a Cloud document is in, or null where its Cloud keeps none. */
  forDocument(store: ThreadsDocumentStore): Promise<WorkspaceAgentsState | null>
  /** A workspace's agents for one of its members, or null where its Cloud keeps none. */
  forWorkspace(ref: WorkspaceRef): Promise<WorkspaceAgentsState | null>
  /** Gives a workspace its first agents, once. */
  seed(
    ref: WorkspaceRef,
    agents: AgentDef[],
    defaultAgent: string | null
  ): Promise<WorkspaceAgentsState>
  put(ref: WorkspaceRef, agent: AgentDef): Promise<WorkspaceAgentsState>
  remove(ref: WorkspaceRef, agentId: string): Promise<WorkspaceAgentsState>
  setDefault(ref: WorkspaceRef, agentId: string | null): Promise<WorkspaceAgentsState>
}

const noWorkspaceAgents = () => Promise.reject(new Error('No Cloud keeps workspace agents'))

export type ThreadsCloudChecks = {
  isCloudBinding(binding: StorageDocumentBinding | null): boolean
  /** A Cloud document shown to view, or opened from someone's link. Reactive. */
  viewsCloudDocument(store: ThreadsDocumentStore): boolean
  /** Of those, one whose threads are shown to this person (06 §2.0). Reactive. */
  viewerReadsThreads(store: ThreadsDocumentStore): boolean
  /**
   * Syncs a Cloud document's threads with its threads room (07 §10 7-7): the link, or null where
   * there is no room for this person.
   */
  joinThreadsRoom(
    store: ThreadsDocumentStore,
    doc: Y.Doc,
    awareness: Awareness
  ): Promise<ThreadsRoomLink | null>
  /** The inbox in the Cloud of the document `store` shows, or null outside Cloud. */
  inbox(store: ThreadsDocumentStore): ThreadsInboxSource | null
  /** Names a Cloud document's version as it is now (03 §2.9). */
  saveVersion(store: EditorStore, name: string): Promise<void>
  /** Workspaces' agents (issue #5). */
  agents: WorkspaceAgentsCloud
}

let cloud: ThreadsCloudChecks = {
  isCloudBinding: () => false,
  viewsCloudDocument: () => false,
  viewerReadsThreads: () => false,
  joinThreadsRoom: async () => null,
  inbox: () => null,
  saveVersion: () => Promise.reject(new Error('No Cloud to save a version in')),
  agents: {
    forDocument: async () => null,
    forWorkspace: async () => null,
    seed: noWorkspaceAgents,
    put: noWorkspaceAgents,
    remove: noWorkspaceAgents,
    setDefault: noWorkspaceAgents
  }
}

/** Workspaces' agents in Cloud; see `ThreadsCloudChecks`. */
export function workspaceAgentsCloud(): WorkspaceAgentsCloud {
  return cloud.agents
}

/** Joins the document's threads room in Cloud, where it has one; see `ThreadsCloudChecks`. */
export function joinThreadsRoom(
  store: ThreadsDocumentStore,
  doc: Y.Doc,
  awareness: Awareness
): Promise<ThreadsRoomLink | null> {
  return cloud.joinThreadsRoom(store, doc, awareness)
}

/** Names the Cloud document's version as it is now; see `ThreadsCloudChecks`. */
export function saveVersionBeforeRun(store: EditorStore, name: string): Promise<void> {
  return cloud.saveVersion(store, name)
}

/** The inbox in the Cloud of the tab's document, where it has one; see `ThreadsCloudChecks`. */
export function threadsInbox(store: ThreadsDocumentStore): ThreadsInboxSource | null {
  return cloud.inbox(store)
}

/**
 * Tells threads how to know Cloud's documents, once at start. Threads do not import Cloud: Cloud
 * reaches threads through the automation bridge, and the import would go round.
 */
export function tellThreadsAboutCloud(checks: ThreadsCloudChecks): void {
  cloud = checks
}

/**
 * Whether the tab's document shows its threads: everywhere but a Cloud document shown to view,
 * or opened from someone's link, whose threads are kept to its editors (06 §2.0). Reactive.
 */
export function threadsAllowedIn(store: EditorStore | null | undefined): store is EditorStore {
  return !!store && (!cloud.viewsCloudDocument(store) || cloud.viewerReadsThreads(store))
}

/**
 * Whether this person directs the tab's document's agents: not on a Cloud document shown to view,
 * or opened from someone's link, whose threads they may only read. There the Companion is not
 * asked about it, and its questions about it go unanswered (07 §6 3-4). Reactive.
 */
export function threadsRunIn(store: EditorStore | null | undefined): store is EditorStore {
  return !!store && !cloud.viewsCloudDocument(store)
}

/** Whether the document is kept in Cloud, where its threads sync through a room. Reactive. */
export function isCloudDocument(store: ThreadsDocumentStore): boolean {
  return cloud.isCloudBinding(store.getStorageBinding())
}

/**
 * Whether the document is this person's and kept in Cloud, where whoever it is shared with would
 * read a copy of its threads: it carries none, and its threads stay on this machine (07 §6 3-3).
 * Reactive.
 */
export function ownsCloudDocument(store: ThreadsDocumentStore): boolean {
  return cloud.isCloudBinding(store.getStorageBinding()) && !cloud.viewsCloudDocument(store)
}

/** Whether the document may carry a copy of its threads (1-11). Reactive. */
export function keepsThreadsCopy(store: ThreadsDocumentStore): boolean {
  return !cloud.viewsCloudDocument(store) && !ownsCloudDocument(store)
}
