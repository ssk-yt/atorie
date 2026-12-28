import { expect, test } from 'bun:test'

import { reportMessage, type WritingCalls } from '#threads/runners/claude'
import type { RunEvents } from '#threads/runners/types'
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'

/** `event` as the CLI passes it on. */
const streamed = (event: object): SDKMessage =>
  Object.assign(
    {
      type: 'stream_event' as const,
      uuid: '00000000-0000-4000-8000-000000000000' as const,
      session_id: 's',
      parent_tool_use_id: null
    },
    { event: event as Extract<SDKMessage, { type: 'stream_event' }>['event'] }
  )
const start = (index: number, id: string, name: string) => ({
  type: 'content_block_start',
  index,
  content_block: { type: 'tool_use', id, name, input: {} }
})
const piece = (index: number, text: string) => ({
  type: 'content_block_delta',
  index,
  delta: { type: 'input_json_delta', partial_json: text }
})

test("a render call's arguments are passed on as they are written, and no other call's", () => {
  const written: string[][] = []
  const ignore = () => undefined
  const events: RunEvents = {
    delta: ignore,
    toolInput: (...args) => void written.push(args),
    toolCalled: ignore,
    toolResult: ignore,
    compacting: ignore,
    usage: ignore,
    rateLimit: ignore
  }
  const writing: WritingCalls = new Map()
  const render = 'mcp__openpencil__render'
  for (const event of [
    { type: 'message_start' },
    start(0, 'read', 'Read'),
    piece(0, '{"file_path"'),
    start(1, 'draw', render),
    piece(1, ''),
    piece(1, '{"jsx":'),
    piece(1, '"<Frame'),
    { type: 'message_start' },
    piece(1, 'of another message')
  ]) {
    reportMessage(streamed(event), events, writing)
  }
  expect(written).toEqual([
    ['draw', render, '{"jsx":'],
    ['draw', render, '"<Frame']
  ])
})
