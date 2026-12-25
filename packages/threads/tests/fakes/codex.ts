#!/usr/bin/env bun
import { serve, textOf } from './rpc'

/*
 * Stands in for `codex app-server`: it says what it was sent, asks before the one tool it calls
 * when a message says "tool", and takes the steering that follows a refusal.
 */
if (process.argv.includes('features')) {
  process.stdout.write('shell_tool  stable  true\nview_image  stable  true\n')
  process.exit(0)
}

const turn = { id: 'turn-1', status: 'completed' }
let model: unknown = null
const steered = Promise.withResolvers<string>()

const rpc = serve(async (method, params, reply) => {
  if (method === 'model/list')
    return reply({
      data: [
        { id: 'gpt-1-mini', displayName: 'GPT-1 mini' },
        {
          id: 'gpt-2',
          displayName: 'GPT-2',
          description: 'The strongest',
          isDefault: true,
          defaultReasoningEffort: 'medium',
          supportedReasoningEfforts: ['low', 'medium', 'ultra'].map((reasoningEffort) => ({
            reasoningEffort
          }))
        },
        { id: 'gpt-0', displayName: 'GPT-0', hidden: true }
      ]
    })
  if (method === 'config/read')
    return reply({ config: { mcp_servers: { mine: { command: 'mine' } } } })
  if (method === 'thread/start') return reply({ thread: { id: 'thread-1' } })
  if (method === 'account/rateLimits/read')
    return reply({
      rateLimits: {
        primary: { usedPercent: 40, windowDurationMins: 300, resetsAt: 1_800_000_000 },
        secondary: null
      }
    })
  if (method === 'turn/steer') {
    steered.resolve(textOf(params.input))
    return reply({})
  }
  if (method !== 'turn/start') return reply({})
  model = params.model
  reply({ turn: { ...turn, status: 'inProgress' } })
  const text = textOf(params.input)
  said('m1', `${String(model)} heard: ${text}`)
  if (text.endsWith('tool') && (await callTool()) === 'decline') said('m2', await steered.promise)
  rpc.notify('thread/tokenUsage/updated', {
    tokenUsage: {
      total: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
      last: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
      modelContextWindow: 1000
    }
  })
  rpc.notify('turn/completed', { turn })
})

function said(id: string, text: string) {
  rpc.notify('item/agentMessage/delta', { itemId: id, delta: text })
  rpc.notify('item/completed', { item: { type: 'agentMessage', id, text } })
}

async function callTool() {
  const item = {
    type: 'mcpToolCall',
    id: 'call-1',
    server: 'openpencil',
    tool: 'eval',
    status: 'inProgress',
    arguments: { code: '1' }
  }
  rpc.notify('item/started', { item })
  const { action } = await rpc.ask('mcpServer/elicitation/request', {
    threadId: 'thread-1',
    turnId: 'turn-1',
    serverName: 'openpencil',
    _meta: {
      codex_approval_kind: 'mcp_tool_call',
      tool_name: 'eval',
      tool_params: { code: '1' }
    }
  })
  rpc.notify('item/completed', {
    item:
      action === 'accept'
        ? { ...item, status: 'completed', result: { content: [{ type: 'text', text: '1' }] } }
        : { ...item, status: 'failed', error: { message: 'user rejected MCP tool call' } }
  })
  return action
}
