import type { DBSchema } from 'idb'
import { fromUint8Array, toUint8Array } from 'js-base64'
import { reactive } from 'vue'

import type { TranscriptLine } from '@open-pencil/threads/protocol'

import { toast } from '@/app/shell/ui'
import {
  APP_DATABASE_NAMES,
  connectAppDatabase,
  defineAppDatabase,
  readStoredBinary,
  storedBinary,
  type StoredBinary
} from '@/app/storage/idb'

import { ThreadStorageFullError, type ThreadBlob, type ThreadBlobStore } from './access'
import { live } from './state'

/** The largest file a message takes; a larger one is refused before it is read. */
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024

interface ThreadBlobDatabase extends DBSchema {
  blobs: { key: string; value: { mediaType: string; data: StoredBinary } }
}

const database = connectAppDatabase(
  defineAppDatabase<ThreadBlobDatabase>({
    name: APP_DATABASE_NAMES.threadBlobs,
    version: 1,
    callbacks: {
      upgrade(upgrading) {
        if (!upgrading.objectStoreNames.contains('blobs')) upgrading.createObjectStore('blobs')
      }
    }
  })
)

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  let hex = ''
  for (const byte of digest) hex += byte.toString(16).padStart(2, '0')
  return hex
}

/**
 * Each Cloud document's store for its threads' blobs, while this page is in its threads room, by
 * document (fork: a document behind another tab stays in its room).
 */
const clouds = new Map<string, ThreadBlobStore>()
let toldFull = false

/** A document's store, the one in front unless the call names one. */
function cloudOf(documentId: string | null = live.documentId): ThreadBlobStore | null {
  return documentId ? (clouds.get(documentId) ?? null) : null
}

/** What shows blobs, told when one can be shown now, or may be found where it was not before. */
const listeners = new Set<() => void>()

/** Calls `listener` whenever a blob becomes showable; returns how to stop. */
export function whenBlobsChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function blobsChanged() {
  for (const listener of listeners) listener()
}

/**
 * Keeps a document's threads' blobs in Cloud too while its threads room is joined, until the
 * returned function stops it.
 */
export function useThreadBlobStore(documentId: string, store: ThreadBlobStore): () => void {
  clouds.set(documentId, store)
  toldFull = false
  // What was not on this device may be in Cloud now: the windows look again.
  blobsChanged()
  return () => {
    if (clouds.get(documentId) === store) clouds.delete(documentId)
  }
}

/**
 * Keeps blobs in the open Cloud document's workspace too (docs/06 §1.3). With its storage full they
 * stay on this device, and the conversation shows them as left out elsewhere.
 */
export async function shareBlobs(blobs: readonly ThreadBlob[], store = cloudOf()): Promise<void> {
  if (!store?.canStore || blobs.length === 0) return
  try {
    await store.store(blobs)
  } catch (error) {
    if (!(error instanceof ThreadStorageFullError)) {
      console.warn('[threads] could not keep images in Cloud:', error)
      return
    }
    if (toldFull) return
    toldFull = true
    toast.error('保存量の上限に達しているため、画像を共有できません')
  }
}

/** Image types told from their first bytes, for a blob read back from Cloud, which keeps none. */
function sniffedType(bytes: Uint8Array): string {
  const starts = (...prefix: number[]) => prefix.every((byte, index) => bytes[index] === byte)
  if (starts(0x89, 0x50, 0x4e, 0x47)) return 'image/png'
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg'
  if (starts(0x47, 0x49, 0x46, 0x38)) return 'image/gif'
  if (starts(0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45) return 'image/webp'
  return 'application/octet-stream'
}

const kindOf = (mediaType: string, fallback: ThreadBlob['kind']): ThreadBlob['kind'] =>
  mediaType.startsWith('image/') ? 'image' : fallback

async function keepHere(sha256: string, mediaType: string, bytes: Uint8Array<ArrayBuffer>) {
  const data = await storedBinary(bytes)
  await (await database.open()).put('blobs', { mediaType, data }, sha256)
}

/**
 * Keeps bytes on this device under their SHA-256 (03 §2.5 `data.blob.*`): what a message attaches,
 * and what the Companion moves out of a transcript; a document in Cloud keeps them there too.
 */
export async function putBlob(
  bytes: Uint8Array<ArrayBuffer>,
  mediaType: string,
  name?: string
): Promise<string> {
  const sha256 = await sha256Hex(bytes)
  await keepHere(sha256, mediaType, bytes)
  void shareBlobs([{ sha256, mediaType, bytes, name, kind: kindOf(mediaType, 'file') }])
  return sha256
}

/**
 * A blob kept on this device, else read back from a Cloud document's workspace: the one in front
 * unless the call names one.
 */
export async function getBlob(
  sha256: string,
  documentId?: string
): Promise<{ mediaType: string; bytes: Uint8Array } | null> {
  const row = await (await database.open()).get('blobs', sha256)
  const bytes = await readStoredBinary(row?.data)
  if (row && bytes) return { mediaType: row.mediaType, bytes }
  const cloud = cloudOf(documentId)
  const loaded = (await cloud?.load([sha256]).catch(() => null))?.get(sha256)
  if (!loaded) return null
  const copy = Uint8Array.from(loaded)
  const mediaType = sniffedType(copy)
  await keepHere(sha256, mediaType, copy)
  return { mediaType, bytes: copy }
}

/** A blob as the Companion sends and takes it: base64 over the socket. */
export async function putBlobBase64(
  sha256: string,
  mediaType: string,
  data: string,
  documentId?: string
) {
  const bytes = Uint8Array.from(toUint8Array(data))
  await keepHere(sha256, mediaType, bytes)
  void shareBlobs(
    [{ sha256, mediaType, bytes, kind: kindOf(mediaType, 'tool-result') }],
    cloudOf(documentId)
  )
}

/** Whether this device keeps the blob. */
export async function hasBlob(sha256: string): Promise<boolean> {
  return (await (await database.open()).getKey('blobs', sha256)) !== undefined
}

export async function getBlobBase64(sha256: string, documentId?: string) {
  const blob = await getBlob(sha256, documentId)
  return blob ? { mediaType: blob.mediaType, data: fromUint8Array(blob.bytes) } : null
}

const urls = reactive(new Map<string, string>())
const loading = new Set<string>()

/** A URL to show a stored image by, once it is read; undefined until then or if it is gone. */
export function blobURL(sha256: string): string | undefined {
  const url = urls.get(sha256)
  if (url || loading.has(sha256)) return url
  loading.add(sha256)
  void (async () => {
    const blob = await getBlob(sha256)
    // Not here yet, as before the document's room has joined: asked again on the next look.
    if (!blob) {
      loading.delete(sha256)
      return
    }
    const file = new Blob([Uint8Array.from(blob.bytes)], { type: blob.mediaType })
    urls.set(sha256, URL.createObjectURL(file))
    blobsChanged()
  })()
  return undefined
}

const BLOB_HASH = /sha256:([0-9a-f]{64})/g
/** How many blobs go to Cloud in one upload when a document's threads start syncing. */
const SHARE_BATCH = 20

/** The blobs a document's threads name: attachments, and what the Companion moved out of lines. */
export function blobsNamed(lines: readonly TranscriptLine[]): string[] {
  const named = new Set<string>()
  for (const line of lines) {
    for (const image of line.attachments?.images ?? []) named.add(image.sha256)
    for (const file of line.attachments?.files ?? []) named.add(file.sha256)
    for (const match of line.raw.matchAll(BLOB_HASH)) if (match[1]) named.add(match[1])
  }
  return [...named]
}

/**
 * Sends the blobs a document's threads name that this device keeps to its Cloud workspace, as
 * the threads start syncing there (docs/06 §1.3, sharing a document that was only here). Cloud
 * takes only what it lacks, so joining again uploads nothing twice.
 */
export async function shareKeptBlobs(hashes: readonly string[], store: ThreadBlobStore) {
  if (!store.canStore) return
  const kept: ThreadBlob[] = []
  for (const sha256 of hashes) {
    if (!(await hasBlob(sha256))) continue
    const blob = await getBlob(sha256)
    if (blob) kept.push({ sha256, ...blob, kind: kindOf(blob.mediaType, 'file') })
  }
  for (let start = 0; start < kept.length; start += SHARE_BATCH)
    await shareBlobs(kept.slice(start, start + SHARE_BATCH), store)
}
