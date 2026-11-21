import type { EditorStore } from '@/app/editor/active-store'
import type { StorageDocumentBinding } from '@/app/integrations/storage/types'

/** What threads read of a tab's document to tell where it is kept. */
export type ThreadsDocumentStore = Pick<EditorStore, 'graph' | 'getStorageBinding'>

/** What threads need to know of Cloud's documents. */
export type ThreadsCloudChecks = {
  isCloudBinding(binding: StorageDocumentBinding | null): boolean
  /** A Cloud document shown to view, or opened from someone's link. Reactive. */
  viewsCloudDocument(store: ThreadsDocumentStore): boolean
}

let cloud: ThreadsCloudChecks = {
  isCloudBinding: () => false,
  viewsCloudDocument: () => false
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
