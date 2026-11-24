import * as v from 'valibot'

import { runnerSchema, shortText, threadIdSchema } from '../schema'

/*
 * Taking a thread over from a runner that went silent (03 §2.7): what the app asks, and how long
 * the room says a runner has been silent.
 */

/**
 * Takes a thread over from a runner that went silent (03 §2.7 `threads.takeover`): `expected` is
 * the lock as the person saw it, so a lock that changed since is not taken.
 */
export const threadsTakeoverParamsSchema = v.object({
  documentId: shortText(128),
  id: threadIdSchema,
  expected: runnerSchema,
  /** In Cloud: the person's account, and its name for the lock to show (03 §5.3). */
  account: v.optional(shortText(128)),
  author: v.optional(shortText(128))
})
export type ThreadsTakeoverParams = v.InferOutput<typeof threadsTakeoverParamsSchema>

/** How long a peer has been silent in the document's threads room (`data.peer.silence`). */
export const peerSilenceResultSchema = v.object({ silentMs: v.pipe(v.number(), v.minValue(0)) })
