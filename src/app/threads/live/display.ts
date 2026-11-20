import * as v from 'valibot'

import type { TranscriptLine } from '@open-pencil/threads/protocol'

import type { MockLine, MockToolCall } from '@/app/threads/mock/store'

const blockSchema = v.looseObject({ type: v.string() })
const entrySchema = v.looseObject({
  type: v.string(),
  message: v.optional(v.looseObject({ content: v.union([v.string(), v.array(blockSchema)]) }))
})

/** The prefix Claude Code puts on the OpenPencil MCP server's tools. */
const MCP_PREFIX = 'mcp__openpencil__'
/** How much of a tool's input the closed tool group shows. */
const DETAIL_LENGTH = 80

type Block = v.InferOutput<typeof blockSchema>

function blocksOf(raw: string): Block[] {
  const parsed = v.safeParse(v.pipe(v.string(), v.parseJson(), entrySchema), raw)
  const content = parsed.success ? parsed.output.message?.content : undefined
  if (typeof content === 'string') return [{ type: 'text', text: content }]
  return content ?? []
}

const field = (block: Block, key: string): unknown => Reflect.get(block, key)
const text = (block: Block) =>
  typeof field(block, 'text') === 'string' ? String(field(block, 'text')) : ''

/** A tool's input in one short line, as the tool group shows it closed (05 §4.8). */
export function toolDetail(input: unknown): string {
  if (input === undefined) return ''
  const json = JSON.stringify(input)
  return json.length > DETAIL_LENGTH ? `${json.slice(0, DETAIL_LENGTH)}…` : json
}

export function toolName(name: string): string {
  return name.startsWith(MCP_PREFIX) ? name.slice(MCP_PREFIX.length) : name
}

function resultText(block: Block): string {
  const content = field(block, 'content')
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((item) => (v.is(blockSchema, item) ? text(item) : '')).join('')
}

/** A person's message, with the layers it was about by the name they have now. */
function humanLine(
  line: TranscriptLine,
  blocks: Block[],
  layerName: (id: string) => string | undefined
): MockLine {
  // A deleted layer is left out.
  const layers = (line.attachments?.layers ?? []).flatMap((id) => {
    const name = layerName(id)
    return name === undefined ? [] : [{ id, name }]
  })
  return {
    role: 'user',
    author: line.author ?? '',
    text: line.attachments?.text ?? blocks.map(text).join(''),
    layers
  }
}

/** Folds tool results into the calls they answer. */
function settleCalls(blocks: Block[], calls: Map<string, MockToolCall>) {
  for (const block of blocks) {
    if (block.type !== 'tool_result') continue
    const call = calls.get(String(field(block, 'tool_use_id')))
    if (!call) continue
    call.status = field(block, 'is_error') === true ? 'error' : 'ok'
    call.output = resultText(block)
  }
}

/** Adds an assistant line's text and tool calls to the reply it belongs to. */
function extendReply(reply: MockLine, blocks: Block[], calls: Map<string, MockToolCall>) {
  for (const block of blocks) {
    if (block.type === 'text')
      reply.text = reply.text ? `${reply.text}\n\n${text(block)}` : text(block)
    if (block.type !== 'tool_use') continue
    const call: MockToolCall = {
      name: toolName(String(field(block, 'name'))),
      detail: toolDetail(field(block, 'input')),
      status: 'running',
      input: JSON.stringify(field(block, 'input'), null, 2)
    }
    calls.set(String(field(block, 'id')), call)
    reply.tools?.push(call)
  }
}

/** A line the Companion wrote, in words (03 §2.4, when a model is not available). */
function noticeText(
  notice: NonNullable<TranscriptLine['notice']>,
  modelLabel: (id: string) => string
): string {
  return `${modelLabel(notice.from)} が使えないため ${modelLabel(notice.to)} で実行`
}

/**
 * A thread's shared transcript as the window shows it (05 §4.6): a person's message, then one
 * reply per run with its text and its tool calls, whose results are folded into the call.
 * Lines other than Claude Code's are skipped until Codex is supported.
 */
export function displayLines(
  lines: readonly TranscriptLine[],
  agentName: string,
  layerName: (id: string) => string | undefined = () => undefined,
  modelLabel: (id: string) => string = (id) => id
): MockLine[] {
  const shown: MockLine[] = []
  const calls = new Map<string, MockToolCall>()
  let reply: MockLine | null = null
  for (const line of lines) {
    if (line.notice) {
      shown.push({ role: 'system', author: '', text: noticeText(line.notice, modelLabel) })
      continue
    }
    if (line.cli !== 'claude') continue
    const blocks = blocksOf(line.raw)
    if (line.type === 'user' && line.author !== undefined) {
      reply = null
      shown.push(humanLine(line, blocks, layerName))
    } else if (line.type === 'user') {
      settleCalls(blocks, calls)
    } else if (line.type === 'assistant') {
      if (!reply || reply.runId !== line.runId) {
        reply = { role: 'assistant', author: agentName, text: '', tools: [], runId: line.runId }
        shown.push(reply)
      }
      extendReply(reply, blocks, calls)
    }
  }
  return shown
}
