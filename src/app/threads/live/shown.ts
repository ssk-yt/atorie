import type { DocRestore, ThreadRecord, TranscriptLine } from '@open-pencil/threads/protocol'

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
  for (const line of shown) {
    const duration = line.runId ? live.durations.get(line.runId) : undefined
    if (duration !== undefined) line.elapsed = seconds(duration)
  }
  const sending = live.sending.get(record.id)
  if (sending) {
    // Shown until the transcript has it: the last message from the same person with the same words.
    const arrived = shown.findLast((line) => line.role === 'user' && line.author === sending.author)
    if (arrived?.text === sending.text) live.sending.delete(record.id)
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
  return shown
}
