import { delay } from 'es-toolkit'

import { errorMessage } from '@open-pencil/std/errors'

import { toast } from '@/app/shell/ui'
import type { CompanionClient } from '@/app/threads/companion/client'
import type { MockThread } from '@/app/threads/mock/store'

import { threadsDocumentId } from './identity'
import { interruptLive } from './interrupt'
import { restThreadAgentNow } from './resting'
import { dropUnansweredRun, revertExchange, threadRunning } from './revert'
import { openThreadsRoom, type ThreadsRoom } from './room'
import { beganHere } from './runs'
import { sentMessages, takeBacks, takenBack, type SentMessage } from './sent'
import { companion, forgetSending, refreshLive } from './session'
import { live } from './state'
import { refusedAsBusy } from './takeover'
import { holdWaiting, waitingLines } from './waiting'

/*
 * Stopping a thread at once with Escape (fork, 05 §5.6): a message its agent has not begun on
 * comes back to the composer as if it had never been sent; a run already at work only stops.
 */

/** How long a stop may take: a CLI still starting ends its turn only once it is up. */
const STOP_MS = 30_000
/** How often the run is asked whether it has ended. */
const STOP_POLL_MS = 150
/** How often it is told to stop again, should the first have come too early to be heard. */
const STOP_AGAIN_MS = 3_000
/** How long the ended run's record may take to land in the threads. */
const RECORD_MS = 10_000

interface ThreadAt {
  documentId: string
  id: string
}

/** Whether the agent's words or a tool call of the run show in the conversation already. */
function hasBegun(thread: MockThread, runId: string): boolean {
  return thread.lines.some(
    (line) => line.role === 'assistant' && line.runId === runId && (line.text || line.tools?.length)
  )
}

/** The message of this page's the thread's agent has not begun on, if there is one. */
function unbegunMessage(thread: MockThread): SentMessage | null {
  const sent = sentMessages.get(thread.id)
  if (!sent) return null
  return sent.runId && hasBegun(thread, sent.runId) ? null : sent
}

/** Ends the thread's CLI, or says the thread still runs: the Companion refuses it until then. */
async function ranOut(client: CompanionClient, at: ThreadAt): Promise<boolean> {
  try {
    await client.request('threads.rewind', at)
    return true
  } catch (error) {
    if (refusedAsBusy(error)) return false
    throw error
  }
}

/** Stops the run and waits until the Companion is done with it and its record is in the threads. */
async function stopRun(client: CompanionClient, room: ThreadsRoom, at: ThreadAt, runId: string) {
  const start = Date.now()
  let told = 0
  while (told === 0 || !(await ranOut(client, at))) {
    if (Date.now() - start > STOP_MS) throw new Error('エージェントが止まりません')
    // Never a run after it, such as a message another thread had waiting.
    if (Date.now() - told > STOP_AGAIN_MS && !room.run(runId)) {
      await client.request('threads.interrupt', at)
      told = Date.now()
    } else {
      await delay(STOP_POLL_MS)
    }
  }
  // One taken out of the line before its turn leaves no record.
  if (!beganHere(runId)) return
  const ended = Date.now()
  while (!room.run(runId) || threadRunning(room, at.id)) {
    if (Date.now() - ended > RECORD_MS) throw new Error('エージェントの記録が届きません')
    await delay(STOP_POLL_MS)
  }
}

/** Takes the message and whatever came of it out of the shared conversation. */
async function takeOut(threadId: string, sent: SentMessage): Promise<void> {
  const runId = await sent.accepted
  const documentId = threadsDocumentId(sent.store)
  if (!runId || !documentId) return
  live.hiddenRuns.add(runId)
  try {
    const at = { documentId, id: threadId }
    const room = openThreadsRoom(documentId)
    const client = await companion()
    if (!client) throw new Error('Companion に接続できません')
    await stopRun(client, room, at, runId)
    await room.linesReady(threadId)
    const written = room.lines(threadId).filter((line) => line.runId === runId)
    if (written.some((line) => line.author === sent.author && !line.via))
      await revertExchange(sent.store, room, threadId, sent.author, false)
    else dropUnansweredRun(room, threadId, runId, sent.author)
    restThreadAgentNow(threadId)
    // A CLI someone's typing started meanwhile resumed with the message still there.
    if (written.length > 0) await ranOut(client, at)
  } finally {
    live.hiddenRuns.delete(runId)
  }
}

function takeBack(thread: MockThread, sent: SentMessage) {
  const threadId = thread.id
  sentMessages.delete(threadId)
  live.starting.delete(threadId)
  holdWaiting(threadId)
  sent.abort.abort()
  if (sent.runId) live.hiddenRuns.add(sent.runId)
  forgetSending(threadId)
  // At once on screen: the message can be mended while its run is still stopping.
  sent.putBack()
  const earlier = takenBack(threadId)
  const done = (async () => {
    await earlier
    try {
      await takeOut(threadId, sent)
    } catch (error) {
      toast.error(`指示を会話から消せませんでした: ${errorMessage(error)}`)
    }
    refreshLive()
  })()
  takeBacks.set(threadId, done)
  void (async () => {
    await done
    if (takeBacks.get(threadId) === done) takeBacks.delete(threadId)
  })()
  refreshLive()
}

/**
 * Stops what you have going in a thread: a message its agent has not begun on is taken back, a
 * run at work stops where it is. Returns whether there was anything to stop, so a key that finds
 * nothing does what it otherwise would. Another machine's run is not yours to stop.
 */
export function stopThread(thread: MockThread): boolean {
  const going = thread.state === 'active' || thread.state === 'awaitingInput'
  if (going && thread.runner && !thread.runner.mine) return false
  const sent = unbegunMessage(thread)
  if (sent) {
    takeBack(thread, sent)
    return true
  }
  if (takeBacks.has(thread.id)) return true
  if (!thread.waiting && !(going && thread.runner?.mine)) {
    // Between two runs: the next message in line was about to go.
    const line = waitingLines.get(thread.id)
    if (!line || line.held) return false
    holdWaiting(thread.id)
    return true
  }
  interruptLive(thread).catch((error: unknown) => {
    toast.error(`エージェントを止められませんでした: ${errorMessage(error)}`)
  })
  return true
}
