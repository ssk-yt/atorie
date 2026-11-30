import * as v from 'valibot'

import { restoreTime, type DocRestore, type TranscriptLine } from '@open-pencil/threads/protocol'

import type { MockCommentRef, MockLine, MockToolCall } from '@/app/threads/mock/store'

/** What the window knows that the transcript does not: names now, and where images are. */
export interface DisplayContext {
  /** A layer's name now, or undefined when it is gone. */
  layerName(id: string): string | undefined
  modelLabel(id: string): string
  /** A URL for an attached image, once it is read. */
  imageURL(sha256: string): string | undefined
  /** A comment a message pointed to, or undefined when it is gone. */
  comment(id: string): MockCommentRef | undefined
  /** The design's restores to a version, oldest first (06 §2.4). */
  restores: readonly DocRestore[]
}

const NO_CONTEXT: DisplayContext = {
  layerName: () => undefined,
  modelLabel: (id) => id,
  imageURL: () => undefined,
  comment: () => undefined,
  restores: []
}

/**
 * The restores a conversation shows, each where it happened among its lines (06 §2.4): the ones
 * after the thread began. `before(ts)` gives the lines of those up to `ts`, once each; `rest()`
 * the ones after its last line.
 */
function restoreLines(restores: readonly DocRestore[], lines: readonly TranscriptLine[]) {
  const began = lines[0]?.ts
  const after = began ? restores.filter((restore) => restore.at > began) : []
  let next = 0
  const line = ({ versionName, by, at }: DocRestore): MockLine => ({
    role: 'system',
    author: '',
    text: `デザインを版『${versionName}』に戻しました(${by} · ${restoreTime(at)})`
  })
  return {
    before(ts: string): MockLine[] {
      const start = next
      while (next < after.length && (after[next]?.at ?? '') <= ts) next++
      return after.slice(start, next).map(line)
    },
    rest: () => after.slice(next).map(line)
  }
}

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

/** The words a line of the CLI's says, its text blocks joined. */
export function lineText(raw: string): string {
  return blocksOf(raw)
    .filter((block) => block.type === 'text')
    .map(text)
    .join(' ')
}

/**
 * A person's message, with what they attached: the layers by the name they have now, images and
 * files, and the comments it pointed to. A deleted layer or comment is left out.
 */
function humanLine(line: TranscriptLine, blocks: Block[], context: DisplayContext): MockLine {
  const sent = line.attachments
  const layers = (sent?.layers ?? []).flatMap((id) => {
    const name = context.layerName(id)
    return name === undefined ? [] : [{ id, name }]
  })
  const images = (sent?.images ?? []).map((image, index) => ({
    name: `image-${index + 1}`,
    kind: 'image' as const,
    url: context.imageURL(image.sha256)
  }))
  const files = (sent?.files ?? []).map((file) => ({ name: file.name, kind: 'file' as const }))
  const comments = (sent?.comments ?? []).flatMap((id) => {
    const comment = context.comment(id)
    return comment ? [comment] : []
  })
  const shown: MockLine = {
    role: 'user',
    author: line.author ?? '',
    text: sent?.text ?? blocks.map(text).join(''),
    layers
  }
  // A message another thread's agent sent (04 §4.5).
  if (line.via) shown.fromThread = line.via.thread
  if (images.length + files.length > 0) shown.attachments = [...images, ...files]
  if (comments.length > 0) shown.comments = comments
  return shown
}

const startedSchema = v.object({ id: v.pipe(v.string(), v.regex(/^t_[0-9a-f]{16}$/)) })

/** The thread a `start_thread` call started, from its result. */
function startedThread(output: string): string | undefined {
  const parsed = v.safeParse(v.pipe(v.string(), v.parseJson(), startedSchema), output)
  return parsed.success ? parsed.output.id : undefined
}

/** Folds tool results into the calls they answer. */
function settleCalls(blocks: Block[], calls: Map<string, MockToolCall>) {
  for (const block of blocks) {
    if (block.type !== 'tool_result') continue
    const call = calls.get(String(field(block, 'tool_use_id')))
    if (!call) continue
    call.status = field(block, 'is_error') === true ? 'error' : 'ok'
    call.output = resultText(block)
    if (call.name === 'start_thread') call.childThreadId = startedThread(call.output)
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
  notice: Extract<NonNullable<TranscriptLine['notice']>, { kind: 'modelFallback' }>,
  context: DisplayContext
): string {
  return `${context.modelLabel(notice.from)} が使えないため ${context.modelLabel(notice.to)} で実行`
}

/**
 * A thread's shared transcript as the window shows it (05 §4.6): a person's message, then one
 * reply per run with its text and its tool calls, whose results are folded into the call.
 * Lines other than Claude Code's are skipped until Codex is supported.
 */
export function displayLines(
  lines: readonly TranscriptLine[],
  agentName: string,
  known: Partial<DisplayContext> = {}
): MockLine[] {
  const context: DisplayContext = { ...NO_CONTEXT, ...known }
  const shown: MockLine[] = []
  const calls = new Map<string, MockToolCall>()
  let reply: MockLine | null = null
  const restored = restoreLines(context.restores, lines)
  // Who answers: the agent the thread was handed over from, until a handover says otherwise.
  const handedOver = lines.find((line) => line.notice?.kind === 'handover')?.notice
  let speaker = handedOver?.kind === 'handover' ? handedOver.from : agentName
  for (const line of lines) {
    for (const restore of restored.before(line.ts)) {
      shown.push(restore)
      reply = null
    }
    // A person's message whose run stopped before the agent took it in: theirs, as sent.
    if (line.notice?.kind === 'unanswered') {
      reply = null
      shown.push(humanLine(line, [], context))
      continue
    }
    if (line.notice?.kind === 'handover') {
      reply = null
      speaker = line.notice.to
      const { by, from, to } = line.notice
      shown.push({
        role: 'system',
        author: '',
        text: `${by} が担当を ${from} から ${to} に替えました`
      })
      continue
    }
    if (line.notice) {
      shown.push({ role: 'system', author: '', text: noticeText(line.notice, context) })
      continue
    }
    if (line.cli !== 'claude') continue
    const blocks = blocksOf(line.raw)
    if (line.type === 'user' && line.author !== undefined) {
      reply = null
      shown.push(humanLine(line, blocks, context))
    } else if (line.type === 'user') {
      settleCalls(blocks, calls)
    } else if (line.type === 'assistant') {
      if (!reply || reply.runId !== line.runId) {
        reply = { role: 'assistant', author: speaker, text: '', tools: [], runId: line.runId }
        shown.push(reply)
      }
      extendReply(reply, blocks, calls)
    }
  }
  for (const restore of restored.rest()) shown.push(restore)
  return shown
}
