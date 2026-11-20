import type { DBSchema } from 'idb'
import { fromUint8Array, toUint8Array } from 'js-base64'
import { reactive } from 'vue'

import {
  APP_DATABASE_NAMES,
  connectAppDatabase,
  defineAppDatabase,
  readStoredBinary,
  storedBinary,
  type StoredBinary
} from '@/app/storage/idb'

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
 * Keeps bytes on this device under their SHA-256 (03 §2.5 `data.blob.*`): what a message attaches,
 * and what the Companion moves out of a transcript. A document in Cloud will keep them there.
 */
export async function putBlob(bytes: Uint8Array<ArrayBuffer>, mediaType: string): Promise<string> {
  const sha256 = await sha256Hex(bytes)
  const data = await storedBinary(bytes)
  await (await database.open()).put('blobs', { mediaType, data }, sha256)
  return sha256
}

export async function getBlob(
  sha256: string
): Promise<{ mediaType: string; bytes: Uint8Array } | null> {
  const row = await (await database.open()).get('blobs', sha256)
  const bytes = await readStoredBinary(row?.data)
  return row && bytes ? { mediaType: row.mediaType, bytes } : null
}

/** A blob as the Companion sends and takes it: base64 over the socket. */
export async function putBlobBase64(sha256: string, mediaType: string, data: string) {
  const bytes = Uint8Array.from(toUint8Array(data))
  const stored = await storedBinary(bytes)
  await (await database.open()).put('blobs', { mediaType, data: stored }, sha256)
}

export async function getBlobBase64(sha256: string) {
  const blob = await getBlob(sha256)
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
    if (!blob) return
    const file = new Blob([Uint8Array.from(blob.bytes)], { type: blob.mediaType })
    urls.set(sha256, URL.createObjectURL(file))
  })()
  return undefined
}
