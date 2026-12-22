import { mkdir, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'

import type { CommentQuote, LayerSummary, OutgoingMessage } from '#threads/protocol/schema'
import { compact } from 'es-toolkit'
import { toUint8Array } from 'js-base64'

import type { BlobStore } from './blobs'

/** Where a thread's attached files go, inside its working folder (03 §3.1). */
export const ATTACHMENT_FOLDER = 'attachments'

/** What the app answers about the layers and comments a message points to. */
export interface AttachmentSource {
  layers(nodeIds: string[]): Promise<LayerSummary[]>
  comments(ids: string[]): Promise<CommentQuote[]>
}

/** A file name that stays a file name: no folders, nothing hidden, nothing empty. */
export function safeFileName(name: string): string {
  const base = basename(name.replaceAll('\\', '/')).replaceAll(/[^\w.\- ]/g, '_')
  const trimmed = base.replace(/^\.+/, '').trim()
  return trimmed || 'file'
}

/** Table cells keep to one line, and a pipe in a name does not end the cell. */
const cell = (text: string) => text.replaceAll('|', '\\|').replaceAll(/\s+/g, ' ')

function layersSection(layers: LayerSummary[]): string {
  if (layers.length === 0) return ''
  const rows = layers.map((layer) => `| ${layer.id} | ${cell(layer.name)} | ${layer.type} |`)
  return ['Selected layers:', '| ID | Name | Type |', '|---|---|---|', ...rows].join('\n')
}

function commentsSection(comments: CommentQuote[]): string {
  if (comments.length === 0) return ''
  const quotes = comments.map((comment) => {
    const on = comment.layer ? ` on ${comment.layer}` : ''
    const text = comment.text.split('\n').join('\n> ')
    return `> ${comment.author}${on} (comment ${comment.id}):\n> ${text}`
  })
  return ['Comments:', ...quotes].join('\n\n')
}

/** The most of an attached text file put into the message itself. */
const MAX_INLINE_CHARS = 100_000

/** A file's text, or null when it is not text. */
function textOf(bytes: Uint8Array): string | null {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return text.includes('\0') ? null : text
  } catch {
    return null
  }
}

/** A file for an agent that cannot open one: its text in the message, or word that it is lost. */
function inlineFile(path: string, bytes: Uint8Array): string {
  const text = textOf(bytes)
  if (text === null)
    return `You cannot open ${path} yourself: tell the person, who can paste its text or a picture.`
  const cut = text.length > MAX_INLINE_CHARS ? '\n(The rest is left out: it is too long.)' : ''
  return `<file path="${path}">\n${text.slice(0, MAX_INLINE_CHARS)}\n</file>${cut}`
}

function filesSection(paths: { path: string; mediaType: string; bytes: number }[]): string {
  if (paths.length === 0) return ''
  const rows = paths.map((file) => `- ${file.path} (${file.mediaType}, ${file.bytes} bytes)`)
  return ['Attached files, in your working folder:', ...rows].join('\n')
}

/** Another thread's agent that sent a message (04 §4.5): its name, its thread, and the hop. */
export interface Sender {
  author: string
  thread: string
  hop: number
}

/** What a message from another thread starts with, so the agent knows where to answer. */
function senderLine({ author, thread, hop }: Sender): string {
  return `[Message from the agent ${author} in thread ${thread} (hop ${hop}). To answer, call post_to_thread with id "${thread}".]`
}

/**
 * The one message the CLI gets for what the person sent (03 §2.4, composing the message): the
 * text, then a short table of the layers, quotes of the comments, and the paths of the files,
 * which are written into the thread's working folder. Images go as image input. Anything that
 * can no longer be found is left out rather than failing the run.
 */
export async function composeMessage(
  message: OutgoingMessage,
  context: {
    cwd: string
    blobs: BlobStore
    source: AttachmentSource
    from?: Sender
    /** The agent has no tool that reads a file: their text goes into the message. */
    inlineFiles?: boolean
  }
): Promise<{ prompt: string; images: { mediaType: string; data: string }[] }> {
  const images: { mediaType: string; data: string }[] = []
  for (const image of message.images ?? []) {
    const blob = await context.blobs.get(image.sha256).catch(() => null)
    if (blob) images.push({ mediaType: image.mediaType, data: blob.data })
  }
  const inlined: string[] = []
  const files: { path: string; mediaType: string; bytes: number }[] = []
  if (message.files?.length) await mkdir(join(context.cwd, ATTACHMENT_FOLDER), { recursive: true })
  for (const file of message.files ?? []) {
    const blob = await context.blobs.get(file.sha256).catch(() => null)
    if (!blob) continue
    const path = join(ATTACHMENT_FOLDER, safeFileName(file.name))
    const bytes = toUint8Array(blob.data)
    await writeFile(join(context.cwd, path), bytes)
    if (context.inlineFiles) inlined.push(inlineFile(path, bytes))
    files.push({ path, mediaType: file.mediaType, bytes: file.bytes })
  }
  const layers = message.layers?.length
    ? await context.source.layers(message.layers).catch(() => [])
    : []
  const comments = message.comments?.length
    ? await context.source.comments(message.comments).catch(() => [])
    : []
  const prompt = compact([
    context.from ? senderLine(context.from) : null,
    message.text,
    layersSection(layers),
    commentsSection(comments),
    filesSection(files),
    ...inlined
  ]).join('\n\n')
  return { prompt, images }
}
