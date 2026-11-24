import { readComments } from '@open-pencil/scene-graph/comments'
import type { OutgoingMessage } from '@open-pencil/threads/protocol'

import { getActiveEditorStoreOrNull } from '@/app/editor/active-store'
import type { MockAttachment, MockCommentRef } from '@/app/threads/mock/store'

import { MAX_ATTACHMENT_BYTES, putBlob } from './blobs'

/** Image types the CLI takes as image input; other images go as files. */
const IMAGE_INPUT_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

/**
 * The files a message attaches, kept on this device by SHA-256 for the Companion to read
 * (03 §2.4 `OutgoingMessage`): images it can show the agent as images, everything else as files.
 */
export async function storeAttachments(
  attachments: MockAttachment[]
): Promise<Pick<OutgoingMessage, 'images' | 'files'>> {
  const images: NonNullable<OutgoingMessage['images']> = []
  const files: NonNullable<OutgoingMessage['files']> = []
  for (const attachment of attachments) {
    const file = attachment.file
    if (!file) continue
    if (file.size > MAX_ATTACHMENT_BYTES) throw new Error(`${file.name} は大きすぎます(20 MB まで)`)
    const mediaType = file.type || 'application/octet-stream'
    const sha256 = await putBlob(new Uint8Array(await file.arrayBuffer()), mediaType, file.name)
    if (IMAGE_INPUT_TYPES.has(mediaType)) images.push({ sha256, mediaType })
    else files.push({ name: attachment.name, sha256, mediaType, bytes: file.size })
  }
  const stored: Pick<OutgoingMessage, 'images' | 'files'> = {}
  if (images.length > 0) stored.images = images
  if (files.length > 0) stored.files = files
  return stored
}

/** A comment a message pointed to, as the conversation shows it; undefined once it is gone. */
export function commentRef(id: string): MockCommentRef | undefined {
  const graph = getActiveEditorStoreOrNull()?.graph
  const thread = graph
    ? readComments(graph).find((candidate) => candidate.id === id && !candidate.deleted)
    : undefined
  return thread ? { id, author: thread.author, text: plainComment(thread.text) } : undefined
}
const plainComment = (body: string) => body.replace(/\[(@[^\]]+)\]\([^)]*\)/g, '$1')
