import type { SessionEntry } from '#threads/runners/types'
import { fromUint8Array, toUint8Array } from 'js-base64'

/** A tool result larger than this goes out of the transcript as a blob (06 §1.4). */
export const TOOL_RESULT_INLINE_MAX = 16 * 1024

/** Where blobs live: the app keeps them, locally or in Cloud (03 §2.5 `data.blob.*`). */
export interface BlobStore {
  put(sha256: string, mediaType: string, base64: string): Promise<void>
  get(sha256: string): Promise<{ mediaType: string; data: string } | null>
}

const IMAGE_MARK = /^\[image sha256:([0-9a-f]{64}) type:([\w.+/-]+) omitted\]$/
const RESULT_MARK = /^\[tool result sha256:([0-9a-f]{64})( json)? omitted\]$/

export async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  let hex = ''
  for (const byte of digest) hex += byte.toString(16).padStart(2, '0')
  return hex
}

type Block = Record<string, unknown>

const isBlock = (value: unknown): value is Block => typeof value === 'object' && value !== null

function base64Image(block: Block): { mediaType: string; data: string } | null {
  if (block.type !== 'image' || !isBlock(block.source)) return null
  const { type, media_type: mediaType, data } = block.source
  if (type !== 'base64' || typeof mediaType !== 'string' || typeof data !== 'string') return null
  return { mediaType, data }
}

const textBytes = (text: string) => new TextEncoder().encode(text)
const fromBase64 = (data: string) => Uint8Array.from(toUint8Array(data))

/** The blocks of an entry's message, if it has a list of them. */
function blocksOf(entry: SessionEntry): unknown[] | null {
  const message = entry.message
  if (!isBlock(message) || !Array.isArray(message.content)) return null
  return message.content
}

function withBlocks(entry: SessionEntry, blocks: unknown[]): SessionEntry {
  return { ...entry, message: { ...(entry.message as Block), content: blocks } }
}

async function offloadBlocks(blocks: unknown[], store: BlobStore, images: string[]) {
  const out: unknown[] = []
  for (const block of blocks) {
    if (!isBlock(block)) {
      out.push(block)
      continue
    }
    const image = base64Image(block)
    if (image) {
      const sha = await sha256Hex(fromBase64(image.data))
      await store.put(sha, image.mediaType, image.data)
      images.push(sha)
      out.push({ type: 'text', text: `[image sha256:${sha} type:${image.mediaType} omitted]` })
      continue
    }
    if (block.type === 'tool_result') {
      out.push(await offloadResult(block, store, images))
      continue
    }
    out.push(block)
  }
  return out
}

/** A tool result with its images out, and itself out when it is still too large. */
async function offloadResult(block: Block, store: BlobStore, images: string[]): Promise<Block> {
  let content = block.content
  if (Array.isArray(content)) content = await offloadBlocks(content, store, images)
  const text = typeof content === 'string' ? content : JSON.stringify(content)
  const bytes = textBytes(text)
  if (bytes.length <= TOOL_RESULT_INLINE_MAX) return { ...block, content }
  const sha = await sha256Hex(bytes)
  const json = typeof content !== 'string'
  await store.put(sha, json ? 'application/json' : 'text/plain', fromUint8Array(bytes))
  return { ...block, content: `[tool result sha256:${sha}${json ? ' json' : ''} omitted]` }
}

/**
 * A session line as the transcript keeps it (04 §1.3, 06 §1.4): its images and its large tool
 * results moved to blobs and replaced by a mark, so the shared data stays small. `images` lists
 * the images it moved.
 */
export async function offloadEntry(
  entry: SessionEntry,
  store: BlobStore
): Promise<{ entry: SessionEntry; images: string[] }> {
  const blocks = blocksOf(entry)
  if (!blocks) return { entry, images: [] }
  const images: string[] = []
  return { entry: withBlocks(entry, await offloadBlocks(blocks, store, images)), images }
}

async function restoreBlocks(blocks: unknown[], store: BlobStore): Promise<unknown[]> {
  const out: unknown[] = []
  for (const block of blocks) {
    if (!isBlock(block)) {
      out.push(block)
      continue
    }
    const image =
      block.type === 'text' && typeof block.text === 'string' ? IMAGE_MARK.exec(block.text) : null
    if (image?.[1]) {
      const blob = await store.get(image[1])
      out.push(
        blob
          ? { type: 'image', source: { type: 'base64', media_type: image[2], data: blob.data } }
          : { type: 'text', text: '[image no longer available]' }
      )
      continue
    }
    if (block.type === 'tool_result') {
      out.push(await restoreResult(block, store))
      continue
    }
    out.push(block)
  }
  return out
}

async function restoreResult(block: Block, store: BlobStore): Promise<Block> {
  const content = block.content
  if (Array.isArray(content)) return { ...block, content: await restoreBlocks(content, store) }
  const mark = typeof content === 'string' ? RESULT_MARK.exec(content) : null
  if (!mark?.[1]) return block
  const blob = await store.get(mark[1])
  if (!blob) return { ...block, content: '[tool result no longer available]' }
  const text = new TextDecoder().decode(fromBase64(blob.data))
  if (!mark[2]) return { ...block, content: text }
  const parsed: unknown = JSON.parse(text)
  return {
    ...block,
    content: Array.isArray(parsed) ? await restoreBlocks(parsed, store) : parsed
  }
}

/** A transcript line's session entry with its blobs put back, for the CLI to resume from. */
export async function restoreEntry(entry: SessionEntry, store: BlobStore): Promise<SessionEntry> {
  const blocks = blocksOf(entry)
  if (!blocks) return entry
  return withBlocks(entry, await restoreBlocks(blocks, store))
}
