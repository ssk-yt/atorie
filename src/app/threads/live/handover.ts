import type { TranscriptLine } from '@open-pencil/threads/protocol'

import type { MockThread } from '@/app/threads/mock/store'
import { AGENTS } from '@/app/threads/mock/store'

import { companion, liveRoom } from './session'
import { liveMe } from './undo'
import { unsentThreads } from './unsent'

/*
 * A thread's agent chosen in its window (fork, `picker.ts`): before the first message the thread
 * simply starts with another one; after it, the thread is handed over, which its conversation
 * says, and the other agent answers from then on, from the same transcript.
 */

/** Whether the thread is still only on this device, waiting for its first message. */
export function waitsForFirstMessage(thread: MockThread): boolean {
  return unsentThreads.has(thread.id)
}

/** Gives `thread` to the agent named `name`: at once before it is sent, else by handing it over. */
export async function chooseThreadAgent(thread: MockThread, name: string): Promise<void> {
  if (!Object.hasOwn(AGENTS, name) || thread.agent.name === name) return
  if (waitsForFirstMessage(thread)) {
    thread.agent = AGENTS[name]
    return
  }
  const room = liveRoom()
  const record = room?.thread(thread.id)
  const def = room?.agents().find((candidate) => candidate.name === name)
  if (!room || !record || !def) return
  if (record.runner) throw new Error('動いている間は、担当を替えられません')
  const at = new Date().toISOString()
  const line: TranscriptLine = {
    uuid: crypto.randomUUID(),
    cli: record.cli,
    type: 'system',
    ts: at,
    raw: '{"type":"system"}',
    notice: { kind: 'handover', from: record.agentName, to: def.name, by: liveMe() }
  }
  room.doc.transact(() => {
    room.putThread({ ...record, agent: def.id, agentName: def.name, updatedAt: at })
    room.appendLines(thread.id, [line])
  })
  // The thread's CLI ends, so the next run starts with the new agent's instructions.
  const client = await companion()
  await client
    ?.request('threads.rewind', { documentId: room.documentId, id: thread.id })
    .catch((error: unknown) => console.warn('[threads] handover', error))
}
