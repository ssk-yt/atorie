/**
 * The trace's worker (`run.ts`): fits the outlines it is sent and answers with the construction,
 * so a large silhouette does not hold up the page.
 */
import { errorMessage } from '@open-pencil/std/errors'

import { traceContours } from './build'
import type { TraceRequest, TraceReply } from './run'

self.addEventListener('message', (event: MessageEvent<TraceRequest>) => {
  const { outlines, options, budget } = event.data
  let reply: TraceReply
  try {
    reply = { result: traceContours(outlines, options, performance.now() + budget) }
  } catch (error) {
    reply = { error: errorMessage(error) }
  }
  self.postMessage(reply, { transfer: [] })
})
