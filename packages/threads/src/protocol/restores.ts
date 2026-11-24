import * as v from 'valibot'

import { threadIdSchema } from './schema'

/*
 * The design restored to a version (06 §2.4): the threads stay as they are, so each conversation
 * shows where it happened, and each agent hears of it before its next message.
 */

/** One restore, as the app of whoever restored it records it in `docRestores`. */
const docRestoreSchema = v.object({
  versionId: v.pipe(v.string(), v.maxLength(64)),
  versionName: v.pipe(v.string(), v.maxLength(200)),
  /** Who restored it, as their messages name them. */
  by: v.pipe(v.string(), v.maxLength(128)),
  at: v.pipe(v.string(), v.isoTimestamp())
})
export type DocRestore = v.InferOutput<typeof docRestoreSchema>

/** `data.restores.since`: the restores since the thread's last run, for the run about to start. */
const restoresSinceParamsSchema = v.object({
  documentId: v.string(),
  threadId: threadIdSchema
})
const restoresSinceResultSchema = v.object({ restores: v.array(docRestoreSchema) })

/** A restore as `docRestores` keeps it, or null for one that does not read as one. */
export function readDocRestore(value: unknown): DocRestore | null {
  const parsed = v.safeParse(docRestoreSchema, value)
  return parsed.success ? parsed.output : null
}

/** What `data.restores.since` asks about. */
export function parseRestoresSince(
  params: unknown
): v.InferOutput<typeof restoresSinceParamsSchema> {
  return v.parse(restoresSinceParamsSchema, params)
}

/** The restores the app answered `data.restores.since` with; none for an answer it could not give. */
export function restoresAnswered(answer: unknown): DocRestore[] {
  const parsed = v.safeParse(restoresSinceResultSchema, answer)
  return parsed.success ? parsed.output.restores : []
}

/** When a restore happened, as the conversation and the agent are told it: hours and minutes. */
export function restoreTime(at: string): string {
  return new Date(at).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })
}

/**
 * What the agent is told before the message of a run that follows restores (06 §2.4), so it does
 * not edit on what it saw before; empty when there were none.
 */
export function restorePreface(restores: readonly DocRestore[]): string {
  return restores
    .map(
      ({ by, versionName, at }) =>
        `(この間に、${by} がデザインを版『${versionName}』(${restoreTime(at)})に戻しました。前に見たレイヤーや値は変わっているかもしれません。必要なら読み直してください)`
    )
    .join('\n')
}
