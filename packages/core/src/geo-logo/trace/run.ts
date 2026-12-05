import type { GeoConstructionBody } from '@open-pencil/scene-graph/geo-logo'
import { toError } from '@open-pencil/std/errors'

import { traceContours, type TraceOptions, type TraceStats } from './build'
import type { Contour } from './contour'

/*
 * Running the trace (fork, docs/03 §1.6) in a worker of its own where the runtime has workers, as
 * `layout/arrange/elk.ts` does, and in place where it has none. The fit stops drawing joints
 * tangent when its time runs out and returns what it has, so a tool call is not cut off.
 */

export type TraceResult = { body: GeoConstructionBody; stats: TraceStats } | null

export interface TraceRequest {
  outlines: Contour[]
  options: TraceOptions
  /** Milliseconds the fit may take. */
  budget: number
}

export type TraceReply = { result: TraceResult } | { error: string }

/** Starts the trace's worker, or is `null` where a runtime has no workers. */
export type StartTraceWorker = (() => Worker) | null

/** How long past its budget a worker may stay silent before it is given up on. */
const GRACE_MS = 3000

/** Traces `outlines` in a worker from `startWorker`, or in place, within `budget` ms. */
export function createTraceRunner(startWorker: StartTraceWorker) {
  return (outlines: Contour[], options: TraceOptions, budget: number): Promise<TraceResult> => {
    const inPlace = () => traceContours(outlines, options, performance.now() + budget)
    if (!startWorker) return Promise.resolve(inPlace())
    let worker: Worker
    try {
      worker = startWorker()
    } catch {
      return Promise.resolve(inPlace())
    }
    return new Promise<TraceResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        worker.terminate()
        reject(new Error('The trace did not finish in time'))
      }, budget + GRACE_MS)
      const done = () => {
        clearTimeout(timer)
        worker.terminate()
      }
      worker.addEventListener('message', (event: MessageEvent<TraceReply>) => {
        done()
        if ('error' in event.data) reject(new Error(event.data.error))
        else resolve(event.data.result)
      })
      worker.addEventListener('error', (event) => {
        done()
        event.preventDefault()
        // A worker that cannot start leaves the trace to run here.
        try {
          resolve(inPlace())
        } catch (error) {
          reject(toError(error))
        }
      })
      const request: TraceRequest = { outlines, options, budget }
      worker.postMessage(request, { transfer: [] })
    })
  }
}

/** Traces outlines in the trace's worker (`createTraceRunner`). */
export const runTrace = createTraceRunner(
  typeof Worker === 'undefined'
    ? null
    : () => new Worker(new URL('./worker.js', import.meta.url), { type: 'module' })
)
