import * as v from 'valibot'

import { defineTool, layoutLength, toolFailure } from '#core/tools/schema'

/**
 * Tools an Atorie thread's agent uses on its own thread (fork, 03 §1.2). The app answers them
 * for a thread's MCP session; anywhere else there is no thread to act on.
 */
const NOT_IN_A_THREAD = 'This tool works only inside an Atorie thread.'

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

export const placeThread = defineTool({
  name: 'place_thread',
  description:
    'Find free canvas for something new and move your thread’s window beside it, so the person ' +
    'finds the work by the thread. Call it before you make new top-level layers, with the width ' +
    'and height of all you will make together, gaps included, then make it at the x and y it ' +
    'answers, inside the parent_id it answers. It looks near the thread, or near near_id. With ' +
    'near_id alone, only the window moves, beside that layer: for work that came out another ' +
    'size, or that was there already.',
  execution: { kind: 'sync', mutation: 'none' },
  exposure: { ai: false, webmcp: false },
  input: v.strictObject({
    width: v.optional(layoutLength('Width of all the new work', 1)),
    height: v.optional(layoutLength('Height of all the new work', 1)),
    near_id: v.optional(
      v.pipe(
        v.string(),
        v.description('A layer to stand near, such as the screen this is a variation of')
      )
    ),
    parent_id: v.optional(
      v.pipe(
        v.string(),
        v.description(
          'The island or section to make it in; by default the open island, else the page'
        )
      )
    )
  }),
  execute: () => toolFailure(NOT_IN_A_THREAD)
})

const threadIdSchema = v.pipe(
  v.string(),
  v.regex(/^t_[0-9a-f]{16}$/),
  v.description('A thread ID (t_…)')
)

export const setThreadIsland = defineTool({
  name: 'set_thread_island',
  description:
    'Say which island threads belong to, or take them out of theirs. A person who opens a thread ' +
    'is taken to its island, or to the map of all islands when it has none. Works on your own ' +
    'thread unless you give others; their windows move with them. A thread about a layer or a ' +
    'comment belongs to the island that is in, and is refused here with what to do instead.',
  execution: { kind: 'sync', mutation: 'none' },
  exposure: { ai: false, webmcp: false },
  input: v.strictObject({
    island_id: v.pipe(
      v.nullable(v.string()),
      v.description('The island (list_islands gives their IDs), or null for none')
    ),
    thread_ids: v.optional(
      v.pipe(
        v.array(threadIdSchema),
        v.minLength(1),
        v.maxLength(200),
        v.description('The threads to put there; your own when left out')
      )
    )
  }),
  execute: () => toolFailure(NOT_IN_A_THREAD)
})

export const startThread = defineTool({
  name: 'start_thread',
  description:
    'Start a thread of its own for another agent, to hand it a piece of the work or ask its view. ' +
    'Give the agent by name, the page and the layers it works on, and a self-contained prompt: it does not see ' +
    'your conversation. It may answer you with post_to_thread. Every message between agents ' +
    'counts towards the document’s hop limit; a refused one answers hop_limit, and then you stop.',
  execution: { kind: 'sync', mutation: 'none' },
  exposure: { ai: false, webmcp: false },
  input: v.strictObject({
    agent: v.pipe(v.string(), v.minLength(1), v.maxLength(32), v.description('The agent’s name')),
    anchors: v.pipe(
      v.array(v.string()),
      v.maxLength(64),
      v.description('Layer IDs the thread is about, all on its page; empty for the whole page')
    ),
    page: v.pipe(
      v.string(),
      v.minLength(1),
      v.description(
        'The page ID the thread works on and its window shows on: your own, from get_current_page (it follows your switch_page), or one from list_pages'
      )
    ),
    prompt: v.pipe(v.string(), v.minLength(1), v.maxLength(20_000), v.description('What to do')),
    title: v.optional(v.pipe(v.string(), v.maxLength(200), v.description('A short title')))
  }),
  execute: () => toolFailure(NOT_IN_A_THREAD)
})

export const postToThread = defineTool({
  name: 'post_to_thread',
  description:
    'Send a message to another thread: one you started, one that wrote to you (its ID comes with ' +
    'its message), or any other. A thread running now takes it once its run ends. Counts towards ' +
    'the hop limit like start_thread.',
  execution: { kind: 'sync', mutation: 'none' },
  exposure: { ai: false, webmcp: false },
  input: v.strictObject({
    id: threadIdSchema,
    text: v.pipe(v.string(), v.minLength(1), v.maxLength(20_000), v.description('The message'))
  }),
  execute: () => toolFailure(NOT_IN_A_THREAD)
})

export const listThreads = defineTool({
  name: 'list_threads',
  description:
    'List the document’s threads, with the agents there are and the island each thread belongs ' +
    'to, to find one to message or see who works on a layer.',
  execution: { kind: 'sync', mutation: 'none' },
  exposure: { ai: false, webmcp: false },
  input: v.strictObject({
    node: v.optional(v.pipe(v.string(), v.description('Only threads about this layer ID'))),
    state: v.optional(v.pipe(v.string(), v.description('Only threads in this state'))),
    started_by: v.optional(v.pipe(v.string(), v.description('A person’s name or a thread ID'))),
    include_archived: v.optional(v.boolean())
  }),
  execute: () => toolFailure(NOT_IN_A_THREAD)
})

export const getThread = defineTool({
  name: 'get_thread',
  description: 'Read a thread: its state, summary, and its last lines.',
  execution: { kind: 'sync', mutation: 'none' },
  exposure: { ai: false, webmcp: false },
  input: v.strictObject({
    id: threadIdSchema,
    lines: v.optional(
      v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(200), v.description('How many'))
    )
  }),
  execute: () => toolFailure(NOT_IN_A_THREAD)
})
