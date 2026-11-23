import { MINUTE_MS, SECOND_MS } from '@open-pencil/std/timing'

/*
 * How long the machines in a document's threads room wait on a run's runner (03 §2.1, §2.7). The
 * values are first guesses, to settle on real machines (03 §9 A-04).
 */

/** A runner silent this long shows as not answering. The app alone decides it. */
export const UNRESPONSIVE_AFTER_MS = MINUTE_MS
/** A runner silent this long may have its thread taken over by another machine. */
export const TAKEOVER_AFTER_MS = 5 * MINUTE_MS
/** How long a takeover waits for the room to sync before it reads the lock again. */
export const LOCK_SETTLE_MS = 2 * SECOND_MS
/** How long a run goes on with no tab of its document open before it stops. */
export const APP_GONE_MS = MINUTE_MS

/** Why a takeover was refused (`-32008`). */
export type TakeoverRefusal = 'runner_alive' | 'too_early' | 'lost_race'

/** The state reason of a thread whose run stopped because its machine went away (01 FR-H11). */
export const RUNNER_LOST = 'runner_lost'
