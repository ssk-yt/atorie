import type { TranscriptLine } from './schema'

/**
 * A long conversation is summarized by its CLI once a turn ends with it over this many bytes
 * (03 §3.2): the next start has less to carry, and the Companion takes it in one frame.
 */
export const COMPACT_OVER_BYTES = 4 * 1024 * 1024

/** The state reason of a thread whose CLI is summarizing its conversation; the app words it. */
export const COMPACTING = 'compacting'

/** Whether the CLI summarized the conversation here: it reads nothing before this line again. */
export function isCompactBoundary(line: TranscriptLine): boolean {
  return line.type === 'system' && line.raw.includes('"subtype":"compact_boundary"')
}
