import { delay } from 'es-toolkit'

import type { ChangeRoomBinding } from './bind'

/** How long a peer waits before asking again for a stored revision it could not get. */
const ASK_AGAIN_MS = 5_000
/** How long the room has to hear of a save from whoever stored it, before it counts as an outside one. */
const HEARD_MS = 1_000

/**
 * Whether `revision`, which the peer shows, is still the stored file's latest, asking `latest`
 * until it says; null is no answer. What the room gives up while the answer is on its way may be in
 * a later revision, so then it asks again. Only a peer that shows the latest may follow the room.
 */
export async function showsLatest(
  changes: Pick<ChangeRoomBinding, 'trimmed'>,
  revision: string,
  latest: () => Promise<string | null>,
  stopped: () => boolean = () => false
): Promise<boolean> {
  while (!stopped()) {
    const trimmed = changes.trimmed()
    const stored = await latest()
    if (stored === null) await delay(ASK_AGAIN_MS)
    else if (stored !== revision) return false
    else if (changes.trimmed() === trimmed) return true
  }
  return false
}

/** Whether the room goes with `revision`, or comes to shortly, as its saver says what it stored. */
export async function roomHeardOf(
  changes: Pick<ChangeRoomBinding, 'revision'>,
  revision: string
): Promise<boolean> {
  if (changes.revision() === revision) return true
  await delay(HEARD_MS)
  return changes.revision() === revision
}
