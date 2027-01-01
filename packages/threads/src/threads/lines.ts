import { isCompactBoundary } from '#threads/protocol/compaction'
import {
  MAX_LINE_BYTES,
  type CLIName,
  type OutgoingMessage,
  type TranscriptLine,
  type Via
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

const fillerSchema = v.object({ message: v.object({ model: v.literal('<synthetic>') }) })
/** What Claude Code writes as the agent's as it resumes from a line of the person's: nobody's words. */
const isFiller = (entry: SessionEntry) =>
  entry.type === 'assistant' &&
  v.is(fillerSchema, entry) &&
  JSON.stringify(entry).includes('"No response requested."')

/**
 * The lines of a CLI's session that go into the shared transcript (04 §1.3): message lines only,
 * images replaced by a reference until blobs are wired, and nothing over the size limit.
 *
 * Claude Code chains each line to the one before it (`parentUuid`), and resumes by walking that
 * chain back from the last line. The lines it is not shared (attachments, costs, titles) sit in
 * that chain, so each shared line is re-linked to the shared line before it: a thread runs one turn
 * at a time, so its shared lines are always one chain. `tip` is the last shared line so far.
 */
export function shareableLines(
  entries: readonly SessionEntry[],
  context: {
    cli: CLIName
    runId: string
    tip: string | null
    author?: string
    attachments?: OutgoingMessage
    via?: Via
  }
): { lines: TranscriptLine[]; tip: string | null } {
  const lines: TranscriptLine[] = []
  let tip = context.tip
  let first = true
  for (const entry of entries) {
    if (!isShared(entry.type) || 'attachment' in entry || typeof entry.uuid !== 'string') continue
    if (isFiller(entry)) continue
    const linked = 'parentUuid' in entry ? { ...entry, parentUuid: tip } : entry
    const raw = JSON.stringify(linked).replace(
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
      if (context.via) line.via = context.via
    }
    lines.push(line)
    tip = entry.uuid
    if (entry.type === 'user') first = false
  }
  return { lines, tip }
}

/** The session lines a transcript holds, as the CLI wrote them, for it to resume from. */
export function sessionEntries(lines: readonly TranscriptLine[]): SessionEntry[] {
  const entries: SessionEntry[] = []
  for (const line of lines) {
    // The Companion's own notices were never the CLI's.
    if (line.notice) continue
    const parsed = v.safeParse(v.pipe(v.string(), v.parseJson(), entrySchema), line.raw)
    if (parsed.success) entries.push(parsed.output)
  }
  return entries
}

/** The lines with the first of the CLI's own following `tip`, the last one the transcript holds. */
export function chainedTo(lines: readonly TranscriptLine[], tip: string | null): TranscriptLine[] {
  const first = lines.findIndex((line) => !line.notice)
  return lines.map((line, index) => {
    if (index !== first) return line
    const entry = v.safeParse(v.pipe(v.string(), v.parseJson(), entrySchema), line.raw)
    if (!entry.success || !('parentUuid' in entry.output)) return line
    return { ...line, raw: JSON.stringify({ ...entry.output, parentUuid: tip }) }
  })
}

/** The last line the CLI wrote, which its next line links to (notices are not in its chain). */
export function chainTip(lines: readonly TranscriptLine[]): string | null {
  return lines.findLast((line) => !line.notice)?.uuid ?? null
}

/** A line the Companion writes into the transcript, for the app to word (`TranscriptLine.notice`). */
export function noticeLine(
  cli: CLIName,
  runId: string,
  notice: NonNullable<TranscriptLine['notice']>
): TranscriptLine {
  return {
    uuid: crypto.randomUUID(),
    cli,
    type: 'system',
    runId,
    ts: new Date().toISOString(),
    raw: '{"type":"system"}',
    notice
  }
}

/**
 * A person's message whose run stopped before its line was shared (01 FR-H11): it stays in the
 * conversation as theirs, but never in the CLI's session, so whoever goes on is not misled.
 */
export function unansweredLine(
  cli: CLIName,
  runId: string,
  person: { author: string; message: OutgoingMessage; via?: Via; at: number }
): TranscriptLine {
  const line: TranscriptLine = {
    uuid: crypto.randomUUID(),
    cli,
    type: 'user',
    runId,
    author: person.author,
    attachments: person.message,
    ts: new Date(person.at).toISOString(),
    raw: '{"type":"system"}',
    notice: { kind: 'unanswered' }
  }
  if (person.via) line.via = person.via
  return line
}

/**
 * How much of the conversation the CLI goes on from, in bytes as the app sends it: `before`, and
 * `lines` after it, counted from the CLI's last summary.
 */
export function carriedBytes(lines: readonly TranscriptLine[], before = 0): number {
  let bytes = before
  for (const line of lines) {
    if (isCompactBoundary(line)) bytes = 0
    bytes += Buffer.byteLength(JSON.stringify(line)) + 1
  }
  return bytes
}
