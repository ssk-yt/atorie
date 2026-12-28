import {
  COMPACTING,
  type DocRestore,
  type ThreadRecord,
  type TranscriptLine
} from '@open-pencil/threads/protocol'

import { useActiveEditorStoreRef } from '@/app/editor/active-store'
import type { MockLine } from '@/app/threads/mock/store'

import { blobURL } from './blobs'
import { displayLines } from './display'
import { seconds } from './labels'
import { modelLabel } from './models'
import { commentRef } from './outgoing'
import { live } from './state'

/**
 * A thread's conversation as the window shows it: the transcript with the design's restores where
 * they happened, a message being sent, and the reply streaming now.
 */
export function shownLines(
  record: ThreadRecord,
  lines: TranscriptLine[],
  agentName: string,
  restores: readonly DocRestore[]
): MockLine[] {
  const going = live.runs.get(record.id)
  const run = going && live.hiddenRuns.has(going.runId) ? undefined : going
  const kept = lines.filter((line) => !line.runId || !live.hiddenRuns.has(line.runId))
  const graph = useActiveEditorStoreRef().value?.graph
  const layerName = (id: string) => graph?.getNode(id)?.name
  const context = { layerName, modelLabel, imageURL: blobURL, comment: commentRef, restores }
  const shown = displayLines(kept, agentName, context).filter(
    (line) => !run || line.runId !== run.runId
  )
  const timed = new Set<string>()
  // Under the last part of a reply: the CLI summarizing on the way splits it.
  for (const line of shown.toReversed()) {
    if (line.role !== 'assistant' || !line.runId || timed.has(line.runId)) continue
    timed.add(line.runId)
    const duration = live.durations.get(line.runId)
    if (duration !== undefined) line.elapsed = seconds(duration)
  }
  const compacting = record.state === 'active' && record.stateReason === COMPACTING
  // It failed before its run began, as when its CLI would not start: no run of it will be heard.
  const taken = live.starting.get(record.id)
  if (taken && record.state === 'error' && Date.parse(record.updatedAt) >= taken)
    live.starting.delete(record.id)
  let next: MockLine | null = null
  const sending = live.sending.get(record.id)
  if (sending) {
    // Shown until the transcript has it: the last message from the same person with the same words.
    const arrived = shown.findLast((line) => line.role === 'user' && line.author === sending.author)
    if (arrived?.text === sending.text) live.sending.delete(record.id)
    // Sent while the conversation is summarized: it goes after that.
    else if (compacting) next = sending
    else shown.push(sending)
  }
  if (run) {
    shown.push({
      role: 'assistant',
      author: agentName,
      text: run.text,
      tools: run.tools,
      streaming: true,
      runId: run.runId
    })
  }
  if (compacting) shown.push({ role: 'system', author: '', compaction: 'running' })
  if (next) shown.push(next)
  return shown
}

/** The conversation, saying first how many earlier lines could not be read yet (`moved.ts`). */
export function withUnread(shown: MockLine[], unread: number): MockLine[] {
  if (unread === 0) return shown
  const text = `以前の会話 ${unread} 件を読み込めていません`
  return [{ role: 'system', author: '', text }, ...shown]
}
