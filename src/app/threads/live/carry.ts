import * as v from 'valibot'

import { isRecord } from '@open-pencil/std/records'
import type { TranscriptLine } from '@open-pencil/threads/protocol'

/*
 * What of a long conversation goes to the Companion, for its CLI to resume from (fork, 03 §2.5
 * `data.lines.load`). The Companion takes the whole conversation as one frame and closes the
 * connection on one past its limit, so a thread grown past it could never be sent to again. The
 * conversation itself stays whole in the document; only the copy that goes is cut.
 */

/** The most a frame may hold for a Companion that does not say (`limits.maxFrameBytes`). */
export const DEFAULT_FRAME_BYTES = 4 * 1024 * 1024
/**
 * Past this, only what the CLI goes on from is sent though all of it would fit: it reads nothing
 * before its last summary, and a phone sends it over a mobile line.
 */
const WHOLE_BYTES = 1024 * 1024
/** Room in a frame for what is around the lines. */
const FRAME_MARGIN_BYTES = 64 * 1024
/** What stands for an old tool result that was left out; one no longer than this stays. */
const LEFT_OUT = '[This older tool result was left out. Run the tool again if you need it.]'

let frameBytes = DEFAULT_FRAME_BYTES

/** The most a frame to the connected Companion may hold. */
export const companionFrameBytes = () => frameBytes

/** Notes what the Companion said it takes, as it answers hello; null for one that does not say. */
export function noteFrameBytes(limit: number | null): void {
  frameBytes = limit ?? DEFAULT_FRAME_BYTES
}

type Entry = Record<string, unknown>

const entrySchema = v.pipe(v.string(), v.parseJson(), v.record(v.string(), v.unknown()))
const boundarySchema = v.object({
  type: v.literal('system'),
  subtype: v.literal('compact_boundary'),
  compactMetadata: v.optional(
    v.object({ preservedMessages: v.optional(v.object({ uuids: v.array(v.string()) })) })
  )
})

const encoder = new TextEncoder()
const lineBytes = (line: TranscriptLine) => encoder.encode(JSON.stringify(line)).length + 1
const bytesOf = (lines: readonly TranscriptLine[]) =>
  lines.reduce((total, line) => total + lineBytes(line), 0)

function entryOf(line: TranscriptLine): Entry | null {
  const parsed = v.safeParse(entrySchema, line.raw)
  return parsed.success ? parsed.output : null
}

const withEntry = (line: TranscriptLine, entry: Entry): TranscriptLine => ({
  ...line,
  raw: JSON.stringify(entry)
})

/**
 * Where the conversation goes on from: the CLI's last summary of it, with the messages it kept
 * from before. The CLI reads nothing older.
 */
function resumesFrom(lines: readonly TranscriptLine[]): number {
  for (let index = lines.length - 1; index >= 0; index--) {
    if (!lines[index].raw.includes('compact_boundary')) continue
    const boundary = v.safeParse(boundarySchema, entryOf(lines[index]))
    if (!boundary.success) continue
    const kept = new Set(boundary.output.compactMetadata?.preservedMessages?.uuids)
    const first = lines.findIndex((line) => kept.has(line.uuid))
    return first === -1 ? index : Math.min(first, index)
  }
  return 0
}

/** The lines from `start`, the first of which follows none. */
function cutAt(lines: readonly TranscriptLine[], start: number): TranscriptLine[] {
  const kept = lines.slice(start)
  const first = kept.findIndex((line) => !line.notice)
  const entry = start > 0 && first !== -1 ? entryOf(kept[first]) : null
  if (entry) kept[first] = withEntry(kept[first], { ...entry, parentUuid: null })
  return kept
}

/** Without the copy of each tool's result the CLI keeps for its own display. */
function withoutDisplayCopy(line: TranscriptLine): TranscriptLine {
  const entry = line.raw.includes('"toolUseResult"') ? entryOf(line) : null
  if (!entry || !('toolUseResult' in entry)) return line
  const { toolUseResult: _, ...rest } = entry
  return withEntry(line, rest)
}

/** With its tool results left out; the calls stay, each with its answer. */
function withoutResults(line: TranscriptLine): TranscriptLine {
  const entry = line.raw.includes('"tool_result"') ? entryOf(line) : null
  if (!entry || !isRecord(entry.message) || !Array.isArray(entry.message.content)) return line
  const content = entry.message.content.map((block: unknown) =>
    isRecord(block) &&
    block.type === 'tool_result' &&
    JSON.stringify(block.content ?? '').length > LEFT_OUT.length
      ? { ...block, content: LEFT_OUT }
      : block
  )
  return withEntry(line, { ...entry, message: { ...entry.message, content } })
}

/**
 * The conversation as it goes to the Companion in a frame of at most `maxBytes`: whole when it
 * is short and fits, else from the CLI's last summary; then without the display copies of tool results; then
 * with the oldest tool results left out; and last, from the earliest of the person's messages
 * that fits.
 */
export function linesToCarry(
  lines: TranscriptLine[],
  maxBytes = DEFAULT_FRAME_BYTES
): TranscriptLine[] {
  const limit = maxBytes - FRAME_MARGIN_BYTES
  if (bytesOf(lines) <= Math.min(limit, WHOLE_BYTES)) return lines
  let kept = cutAt(lines, resumesFrom(lines))
  if (bytesOf(kept) <= limit) return kept
  kept = kept.map(withoutDisplayCopy)
  let size = bytesOf(kept)
  for (let index = 0; index < kept.length && size > limit; index++) {
    const shorter = withoutResults(kept[index])
    size += lineBytes(shorter) - lineBytes(kept[index])
    kept[index] = shorter
  }
  if (size <= limit) return kept
  let start = 0
  for (let index = 0; index < kept.length; index++) {
    if (index > 0 && size <= limit && kept[index].author !== undefined) {
      start = index
      break
    }
    size -= lineBytes(kept[index])
  }
  return start === 0 ? kept : cutAt(kept, start)
}
