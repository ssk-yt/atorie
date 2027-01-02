import { createStorageAdapter, storageLocationOf } from '@/app/integrations/storage'
import type { StorageLocation } from '@/app/integrations/storage/types'
import { createCanvasId } from '@/app/storage/id'
import { getLocalCanvasStore, type LocalCanvasMeta } from '@/app/storage/local-store'
import { kickSyncEngine } from '@/app/storage/sync/engine'
import { getOutbox } from '@/app/storage/sync/outbox'
import {
  persistStorageCanvasLocally,
  seedStorageCanvasFromRemote
} from '@/app/storage/sync/persist'
import { emitStorageWorkspaceEvent } from '@/app/storage/workspace/events'

/**
 * Ways out of a conflict, where this device holds edits made from a revision the provider has
 * since replaced. Until one runs, both versions are kept: the local bytes here and the newer
 * revision on the provider.
 */

async function conflictedCanvas(canvasId: string) {
  const store = getLocalCanvasStore()
  const meta = await store.getMeta(canvasId)
  if (meta?.syncStatus !== 'conflict') {
    throw new Error('This document has no conflict to resolve')
  }
  return { store, meta }
}

/** A document's bytes as its provider holds them, with their revision when it tracks them. */
export type StoredVersion = { bytes: Uint8Array; revision: string | null }

/** The provider's current revision of a document, or null when it names none. */
export async function storedRevision(
  location: StorageLocation,
  canvasId: string
): Promise<string | null> {
  const adapter = createStorageAdapter(location)
  if (adapter.getDocumentRevision) return adapter.getDocumentRevision(canvasId)
  const documents = await adapter.listDocuments()
  return documents.find((document) => document.id === canvasId)?.revision ?? null
}

/** Drops a document's queued uploads, for edits that are kept elsewhere. */
export async function dropCanvasUploads(canvasId: string): Promise<void> {
  const outbox = getOutbox()
  const jobs = await outbox.list()
  await Promise.all(
    jobs
      .filter((job) => job.canvasId === canvasId && job.type !== 'deleteCanvas')
      .map((job) => outbox.remove(job.id))
  )
}

/** Discards this device's edits and takes the provider's newer revision. */
export async function takeStoredVersion(canvasId: string): Promise<void> {
  await conflictedCanvas(canvasId)
  await adoptStoredVersion(canvasId)
}

/**
 * Makes the provider's current revision this device's copy, dropping queued uploads, as after
 * the document was restored to a version elsewhere. Returns the bytes with their revision, as
 * another tab of the document may overwrite the local copy at any moment.
 */
export async function adoptStoredVersion(canvasId: string): Promise<StoredVersion> {
  const content = await storedVersion(canvasId)
  await keepStoredVersion(canvasId, content)
  return content
}

async function copyOf(canvasId: string): Promise<LocalCanvasMeta> {
  const meta = await getLocalCanvasStore().getMeta(canvasId)
  if (!meta) throw new Error('This device has no copy of the document')
  return meta
}

/** The provider's current revision of a document, leaving this device's copy as it is. */
export async function storedVersion(canvasId: string): Promise<StoredVersion> {
  const location = storageLocationOf(await copyOf(canvasId))
  const { bytes, revision } = await createStorageAdapter(location).getDocument(canvasId)
  return { bytes, revision }
}

/** Makes `content` this device's copy of a document, dropping queued uploads. */
export async function keepStoredVersion(canvasId: string, content: StoredVersion): Promise<void> {
  const meta = await copyOf(canvasId)
  const location = storageLocationOf(meta)
  await dropCanvasUploads(canvasId)
  await seedStorageCanvasFromRemote({
    ...location,
    canvasId,
    name: meta.name,
    updatedAt: new Date().toISOString(),
    figBytes: content.bytes,
    remoteRevision: content.revision
  })
  emitStorageWorkspaceEvent({ ...location, documentId: canvasId, kind: 'changed' })
}

/**
 * Saves this device's edits as a new document beside the original, then takes the provider's
 * revision for the original. Returns the copy's ID.
 */
export async function keepBothVersions(canvasId: string, copyName: string): Promise<string> {
  const { store, meta } = await conflictedCanvas(canvasId)
  const local = await store.readFig(canvasId)
  if (!local?.byteLength) throw new Error('This device no longer has its version of the document')
  const copyId = createCanvasId()
  await persistStorageCanvasLocally({
    ...storageLocationOf(meta),
    canvasId: copyId,
    name: copyName,
    figBytes: local
  })
  await takeStoredVersion(canvasId)
  return copyId
}

/**
 * Ends a conflict whose edits the provider now holds, as after another device stored them, so
 * nothing is left to upload. The copy here keeps the revision it was edited from: it is older than
 * the provider's, which opening the document again then downloads.
 */
export async function settleStoredConflict(canvasId: string): Promise<void> {
  const { store, meta } = await conflictedCanvas(canvasId)
  await dropCanvasUploads(canvasId)
  await store.updateMeta(canvasId, {
    syncStatus: 'synced',
    conflictRevision: null,
    lastSyncedAt: new Date().toISOString(),
    lastSyncError: null
  })
  emitStorageWorkspaceEvent({ ...storageLocationOf(meta), documentId: canvasId, kind: 'synced' })
}

/** Uploads this device's edits over the provider's newer revision. */
export async function replaceStoredVersion(canvasId: string): Promise<void> {
  const { store, meta } = await conflictedCanvas(canvasId)
  // Replacing builds on the provider's newest revision; a conflict that couldn't name it is
  // looked up first, or the upload would build on the old base and conflict again.
  const newest = meta.conflictRevision ?? (await storedRevision(storageLocationOf(meta), canvasId))
  await store.updateMeta(canvasId, {
    syncStatus: 'pending',
    remoteRevision: newest ?? meta.remoteRevision ?? null,
    conflictRevision: null,
    lastSyncError: null
  })
  const outbox = getOutbox()
  const jobs = (await outbox.list()).filter(
    (job) => job.canvasId === canvasId && job.type === 'putCanvas'
  )
  if (jobs.length === 0) {
    await outbox.enqueue({ canvasId, type: 'putCanvas', revision: meta.revision })
  } else {
    const now = Date.now()
    await Promise.all(jobs.map((job) => outbox.update({ ...job, nextAttemptAt: now })))
  }
  emitStorageWorkspaceEvent({ ...storageLocationOf(meta), documentId: canvasId, kind: 'changed' })
  void kickSyncEngine()
}
