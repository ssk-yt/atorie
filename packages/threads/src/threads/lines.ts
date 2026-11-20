import {
  MAX_LINE_BYTES,
  type CLIName,
  type OutgoingMessage,
  type TranscriptLine
} from '#threads/protocol/schema'
import type { SessionEntry } from '#threads/runners/types'
import * as v from 'valibot'

/** The session lines the threads share; the rest (titles, costs, prompts the CLI saw) stay local. */
const SHARED_TYPES = new Set(['user', 'assistant', 'system', 'summary'])
const IMAGE_BLOCK =
  /\{"type":"image","source":\{"type":"base64","media_type":"[^"]+","data":"[^"]+"\}\}/g
const entrySchema = v.looseObject({ type: v.string(), uuid: v.optional(v.string()) })

type SharedType = TranscriptLine['type']
const isShared = (type: string): type is SharedType => SHARED_TYPES.has(type)

/**
 * The lines of a CLI's session that go into the shared transcript (04 §1.3): message lines only,
 * images replaced by a reference until blobs are wired, and nothing over the size limit.
 */
export function shareableLines(
  entries: readonly SessionEntry[],
  context: { cli: CLIName; runId: string; author?: string; attachments?: OutgoingMessage }
): TranscriptLine[] {
  const lines: TranscriptLine[] = []
  let first = true
  for (const entry of entries) {
    if (!isShared(entry.type) || 'attachment' in entry || typeof entry.uuid !== 'string') continue
    const raw = JSON.stringify(entry).replace(
      IMAGE_BLOCK,
      '{"type":"text","text":"[image omitted]"}'
    )
    if (new TextEncoder().encode(raw).length > MAX_LINE_BYTES) continue
    const line: TranscriptLine = {
      uuid: entry.uuid,
      cli: context.cli,
      type: entry.type,
      runId: context.runId,
      ts: typeof entry.timestamp === 'string' ? entry.timestamp : new Date().toISOString(),
      raw
    }
    // The person's own message is the run's first user line; tool results come back as user lines too.
    if (first && entry.type === 'user' && context.author !== undefined) {
      line.author = context.author
      if (context.attachments) line.attachments = context.attachments
    }
    lines.push(line)
    if (entry.type === 'user') first = false
  }
  return lines
}

/** The session lines a transcript holds, as the CLI wrote them, for it to resume from. */
export function sessionEntries(lines: readonly TranscriptLine[]): SessionEntry[] {
  const entries: SessionEntry[] = []
  for (const line of lines) {
    const parsed = v.safeParse(v.pipe(v.string(), v.parseJson(), entrySchema), line.raw)
    if (parsed.success) entries.push(parsed.output)
  }
  return entries
}
