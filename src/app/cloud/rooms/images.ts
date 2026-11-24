import { groupBy, limitAsync } from 'es-toolkit'
import { fromUint8Array } from 'js-base64'

import {
  CloudAPIError,
  cloudChecksum,
  uploadCloudImages,
  type CloudAPIClient,
  downloadCloudImage
} from '@open-pencil/cloud/client'
import {
  isCloudChecksum,
  type DocumentImageLink,
  type ResolveDocumentShareInput
} from '@open-pencil/cloud/contract'

import type { RoomImageStore } from '@/app/collab/images'
import { storageFetch } from '@/app/integrations/storage/s3/fetch'
import { ThreadStorageFullError, type ThreadBlobStore } from '@/app/threads/live/access'

const IMAGE_LOAD_CONCURRENCY = 6

/**
 * The bytes of each reference, downloaded once per checksum however many names share it. A
 * reference that is no checksum, or an image whose download fails, is left out, so the others
 * still load.
 */
async function loadLinked(
  refs: readonly { name: string; ref: string }[],
  links: (checksums: string[]) => Promise<DocumentImageLink[]>
): Promise<ReadonlyMap<string, Uint8Array>> {
  const byChecksum = groupBy(
    refs.filter((ref) => isCloudChecksum(ref.ref)),
    (ref) => ref.ref
  )
  const checksums = Object.keys(byChecksum)
  const loaded = new Map<string, Uint8Array>()
  if (checksums.length === 0) return loaded
  const download = limitAsync(
    (link: DocumentImageLink) => downloadCloudImage(link, storageFetch),
    IMAGE_LOAD_CONCURRENCY
  )
  await Promise.allSettled(
    (await links(checksums)).map(async (link) => {
      const bytes = await download(link)
      for (const ref of byChecksum[link.checksum] ?? []) loaded.set(ref.name, bytes)
    })
  )
  return loaded
}

/**
 * A Cloud room's images, kept in the document's workspace under their SHA-256: an editor stores
 * what it adds, and everyone with access loads what the room names.
 */
export function cloudRoomImages(
  client: Pick<CloudAPIClient, 'requestImageUploads' | 'commitImageUploads' | 'getImageLinks'>,
  documentId: string,
  canStore: boolean
): RoomImageStore {
  return {
    canStore,
    async store(images) {
      const named = await Promise.all(
        images.map(async (image) => ({ ...image, checksum: await cloudChecksum(image.bytes) }))
      )
      await uploadCloudImages({
        cloud: client,
        documentId,
        images: named,
        objectFetch: storageFetch
      })
      return new Map(named.map((image) => [image.name, image.checksum]))
    },
    load: (refs) => loadLinked(refs, (checksums) => client.getImageLinks(documentId, checksums))
  }
}

/** A guest's view of a shared Cloud room's images: it loads what the room names and stores none. */
export function sharedCloudRoomImages(
  client: Pick<CloudAPIClient, 'getSharedImageLinks'>,
  shareId: string,
  share: ResolveDocumentShareInput
): RoomImageStore {
  return {
    canStore: false,
    store: async () => new Map(),
    load: (refs) =>
      loadLinked(refs, (checksums) => client.getSharedImageLinks(shareId, share, checksums))
  }
}

/** A SHA-256 in hex, as threads name their blobs, in base64, as Cloud names stored objects. */
function cloudChecksumOfHex(hex: string): string {
  const bytes = new Uint8Array(hex.length / 2)
  for (let index = 0; index < bytes.length; index++)
    bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16)
  return fromUint8Array(bytes)
}

/**
 * A Cloud document's threads' images and files (fork, docs/06 §1.3): kept in its workspace beside
 * the design's images, through the same uploads, and recorded as the threads', so the cleanup of
 * images no revision uses leaves them; read back by checksum.
 */
export function cloudThreadBlobs(
  client: Pick<
    CloudAPIClient,
    'requestImageUploads' | 'commitImageUploads' | 'getImageLinks' | 'keepThreadAttachments'
  >,
  documentId: string,
  canStore: boolean
): ThreadBlobStore {
  return {
    canStore,
    async store(blobs) {
      if (!canStore || blobs.length === 0) return
      const named = blobs.map((blob) => ({ ...blob, checksum: cloudChecksumOfHex(blob.sha256) }))
      try {
        await uploadCloudImages({
          cloud: client,
          documentId,
          images: named,
          objectFetch: storageFetch
        })
      } catch (error) {
        if (error instanceof CloudAPIError && error.code === 'storage_quota_exceeded')
          throw new ThreadStorageFullError()
        throw error
      }
      await client.keepThreadAttachments(
        documentId,
        named.map((blob) => ({
          checksum: blob.checksum,
          kind: blob.kind,
          mediaType: blob.mediaType,
          ...(blob.name ? { name: blob.name } : {})
        }))
      )
    },
    async load(hashes) {
      const refs = hashes.map((hex) => ({ name: hex, ref: cloudChecksumOfHex(hex) }))
      return loadLinked(refs, (checksums) => client.getImageLinks(documentId, checksums))
    }
  }
}

/** A shared document's threads' images and files, as a guest on its link loads them; it adds none. */
export function sharedCloudThreadBlobs(
  client: Pick<CloudAPIClient, 'getSharedImageLinks'>,
  shareId: string,
  share: ResolveDocumentShareInput
): ThreadBlobStore {
  return {
    canStore: false,
    store: async () => undefined,
    async load(hashes) {
      const refs = hashes.map((hex) => ({ name: hex, ref: cloudChecksumOfHex(hex) }))
      return loadLinked(refs, (checksums) => client.getSharedImageLinks(shareId, share, checksums))
    }
  }
}
