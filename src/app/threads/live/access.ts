import type { Awareness } from 'y-protocols/awareness'
import type * as Y from 'yjs'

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
  /** Where the threads' images and files are kept in Cloud (docs/06 §1.3). */
  blobs: ThreadBlobStore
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
export type ThreadsCloudChecks = {
  isCloudBinding(binding: StorageDocumentBinding | null): boolean
  /** A Cloud document shown to view, or opened from someone's link. Reactive. */
  viewsCloudDocument(store: ThreadsDocumentStore): boolean
  /**
   * Syncs a Cloud document's threads with its threads room (07 §10 7-7): the link, or null where
   * there is no room for this person.
   */
  joinThreadsRoom(
    store: ThreadsDocumentStore,
    doc: Y.Doc,
    awareness: Awareness
  ): Promise<ThreadsRoomLink | null>
}

let cloud: ThreadsCloudChecks = {
  isCloudBinding: () => false,
  viewsCloudDocument: () => false,
  joinThreadsRoom: async () => null
}

/** Joins the document's threads room in Cloud, where it has one; see `ThreadsCloudChecks`. */
export function joinThreadsRoom(
  store: ThreadsDocumentStore,
  doc: Y.Doc,
  awareness: Awareness
): Promise<ThreadsRoomLink | null> {
  return cloud.joinThreadsRoom(store, doc, awareness)
}

/**
 * Tells threads how to know Cloud's documents, once at start. Threads do not import Cloud: Cloud
 * reaches threads through the automation bridge, and the import would go round.
 */
export function tellThreadsAboutCloud(checks: ThreadsCloudChecks): void {
  cloud = checks
}

/**
 * Whether threads work on the tab's document: not on a Cloud document shown to view, or opened
 * from someone's link. There no thread shows, the Companion is not asked about it, and its
 * questions about it go unanswered (07 §6 3-4). Reactive.
 */
export function threadsAllowedIn(store: EditorStore | null | undefined): store is EditorStore {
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
