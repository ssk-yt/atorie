#!/usr/bin/env bun
import * as v from 'valibot'

import { serve, textOf } from './rpc'

/*
 * Stands in for the Antigravity CLI: `agy models`, and `agy acp`, which says what it was sent and
 * asks before the one tool it calls when a message says "tool". A refused call ends its turn
 * without a word, as the real one does.
 */
if (process.argv[2] === 'models') {
  process.stdout.write(
    'gemini-2-flash-high\tGemini Flash (High)\ngemini-2-flash-low\tGemini Flash (Low)\ngemini-1\tGemini One\n'
  )
  process.exit(0)
}

let model: unknown = 'none'
const update = (params: object) =>
  rpc.notify('session/update', { sessionId: 'session-1', update: params })
const say = (text: string) =>
  update({ sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text } })

const rpc = serve(async (method, params, reply) => {
  if (method === 'session/new') return reply({ sessionId: 'session-1' })
  if (method === 'session/set_model') model = params.modelId
  if (method !== 'session/prompt') return reply({})
  const text = textOf(params.prompt)
  say(`${String(model)} heard: ${text}`)
  if (text.endsWith('tool')) await callTool()
  update({ sessionUpdate: 'usage_update', used: 20, size: 1000 })
  reply({ stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 5 } })
})

async function callTool() {
  const call = {
    toolCallId: 'call-1',
    name: 'call_mcp_tool',
    rawInput: { ServerName: 'openpencil', ToolName: 'eval', Arguments: { code: '1' } }
  }
  update({ sessionUpdate: 'tool_call', ...call, status: 'pending' })
  const { outcome } = await rpc.ask('session/request_permission', {
    sessionId: 'session-1',
    toolCall: { toolCallId: 'call-1' },
    options: [
      { optionId: 'yes', kind: 'allow_once' },
      { optionId: 'no', kind: 'reject_once' }
    ]
  })
  const allowed = v.is(v.object({ optionId: v.literal('yes') }), outcome)
  update({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'call-1',
    status: allowed ? 'completed' : 'failed',
    rawOutput: allowed ? '1' : 'permission check failed'
  })
}
