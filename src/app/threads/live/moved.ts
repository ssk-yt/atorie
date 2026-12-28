import { deflateSync, inflateSync, strFromU8, strToU8 } from 'fflate'
import * as v from 'valibot'

import { transcriptLineSchema, type TranscriptLine } from '@open-pencil/threads/protocol'

/*
 * Lines of a transcript kept outside the threads room (fork, docs/06 §2.2): a stretch of finished
 * runs becomes one compressed blob beside the threads' images, and the transcript holds this
 * element in its place, so a room grows with what goes on now and not with all that was ever said.
 */

const movedLinesSchema = v.object({
  /** The blob holding the lines, by its SHA-256. */
  moved: v.pipe(v.string(), v.regex(/^[0-9a-f]{64}$/)),
  count: v.pipe(v.number(), v.integer(), v.minValue(1))
})
export type MovedLines = v.InferOutput<typeof movedLinesSchema>

const linesSchema = v.array(transcriptLineSchema)

/** A transcript's element as moved lines, or null for a line or anything else. */
export function readMovedLines(value: unknown): MovedLines | null {
  const parsed = v.safeParse(movedLinesSchema, value)
  return parsed.success ? parsed.output : null
}

/** Lines as the blob that holds them. */
export function packLines(lines: readonly TranscriptLine[]): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(deflateSync(strToU8(JSON.stringify(lines))))
}

/** The lines a blob holds; throws when it is not what `moved` names. */
export function unpackLines(bytes: Uint8Array, moved: MovedLines): TranscriptLine[] {
  const lines = v.parse(linesSchema, JSON.parse(strFromU8(inflateSync(bytes))))
  if (lines.length !== moved.count)
    throw new Error(`Moved lines ${moved.moved} hold ${lines.length} lines, not ${moved.count}`)
  return lines
}
