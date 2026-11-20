import * as v from 'valibot'

import { defineTool, toolFailure } from '#core/tools/schema'

/**
 * Tools an OpenFigma thread's agent uses on its own thread (fork, 03 §1.2). The app answers them
 * for a thread's MCP session; anywhere else there is no thread to act on.
 */
const NOT_IN_A_THREAD = 'This tool works only inside an OpenFigma thread.'

export const setThreadSummary = defineTool({
  name: 'set_thread_summary',
  description:
    'Say where your thread stands, for the people who follow it: a summary of what you did or ' +
    'found, and optionally a better title. Call it when you finish, and set state to ' +
    'awaitingInput when you need the person to decide or answer before you can go on.',
  execution: { kind: 'sync', mutation: 'none' },
  exposure: { ai: false, webmcp: false },
  input: v.strictObject({
    summary: v.pipe(
      v.string(),
      v.minLength(1),
      v.maxLength(2000),
      v.description('What the thread did or found, in a sentence or two')
    ),
    title: v.optional(
      v.pipe(v.string(), v.minLength(1), v.maxLength(200), v.description('A short title'))
    ),
    state: v.optional(
      v.pipe(
        v.picklist(['complete', 'awaitingInput']),
        v.description('complete when done; awaitingInput when the person must answer first')
      )
    )
  }),
  execute: () => toolFailure(NOT_IN_A_THREAD)
})
