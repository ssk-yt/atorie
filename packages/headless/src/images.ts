import { uniq } from 'es-toolkit/array'
import type * as Y from 'yjs'

import {
  cloudChecksum,
  downloadCloudImage,
  uploadCloudImages,
  type CloudAPIClient
} from '@open-pencil/cloud/client'
import { isCloudChecksum } from '@open-pencil/cloud/contract'
import { errorMessage } from '@open-pencil/std/errors'

/**
 * A room's images as a tab keeps them (`src/app/collab/images.ts`): the room names each by its
 * checksum, and the bytes lie in the document's workspace. This peer stores what its agent adds,
 * and loads what the room names once something is about to be drawn.
 */
export function createRoomImages(options: {
  ydoc: Y.Doc
  /** The open document's images, by name. */
  images: () => Map<string, Uint8Array>
  cloud: Pick<CloudAPIClient, 'requestImageUploads' | 'commitImageUploads' | 'getImageLinks'>
  documentId: string
  canStore: boolean
}) {
  const { ydoc, images, cloud, documentId, canStore } = options
  const bytesInRoom = ydoc.getMap<Uint8Array>('images')
  const refs = ydoc.getMap<string>('imageRefs')
  const storing = new Map<string, Promise<void>>()

  async function store(name: string, bytes: Uint8Array) {
    const checksum = await cloudChecksum(bytes)
    await uploadCloudImages({
      cloud,
      documentId,
      images: [{ bytes, checksum }],
      objectFetch: fetch
    })
    refs.set(name, checksum)
  }

  return {
    hasRef: (name: string) => refs.has(name),
    /** Takes an image a layer uses; false leaves its bytes to travel in the room. */
    share(name: string, bytes: Uint8Array): boolean {
      if (!canStore) return false
      if (refs.has(name) || storing.has(name)) return true
      const upload = store(name, bytes)
        .catch((error: unknown) => {
          // As a peer that cannot store images leaves them; a tab stores them later.
          process.stderr.write(`[atorie] could not store an image: ${errorMessage(error)}\n`)
          bytesInRoom.set(name, bytes)
        })
        .finally(() => storing.delete(name))
      storing.set(name, upload)
      return true
    },
    /** Resolves once every image the agent added is stored and named in the room. */
    async settled() {
      while (storing.size > 0) await Promise.all(storing.values())
    },
    /** Loads the images the room names that the document lacks; one that fails is left out. */
    async load() {
      const missing = [...refs].filter(([name, ref]) => !images().has(name) && isCloudChecksum(ref))
      if (missing.length === 0) return
      try {
        const checksums = uniq(missing.map(([, ref]) => ref))
        const links = await cloud.getImageLinks(documentId, checksums)
        await Promise.allSettled(
          links.map(async (link) => {
            const bytes = await downloadCloudImage(link, fetch)
            for (const [name, ref] of missing) if (ref === link.checksum) images().set(name, bytes)
          })
        )
      } catch (error) {
        process.stderr.write(`[atorie] could not load images: ${errorMessage(error)}\n`)
      }
    }
  }
}
