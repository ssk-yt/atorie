import { compact } from 'es-toolkit'
import * as v from 'valibot'

import type { SessionEntry } from './types'

/*
 * The conversation so far, in words, for a coding agent that did not have it itself: one whose
 * process starts again, one on another machine, or one a person switched the thread to (03 §3.4).
 * The transcript is in one form whichever agent wrote it (`session-log.ts`).
 */

/** The most of a conversation handed over, its latest part, and of one tool's input or result. */
const MAX_CHARS = 200_000
const MAX_TOOL_CHARS = 600

const blockSchema = v.looseObject({ type: v.string() })
const messageSchema = v.looseObject({
  message: v.looseObject({ content: v.union([v.string(), v.array(blockSchema)]) })
})
type Block = v.InferOutput<typeof blockSchema>

const short = (text: string) =>
  text.length > MAX_TOOL_CHARS ? `${text.slice(0, MAX_TOOL_CHARS)}…` : text

function textIn(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((item: unknown) => {
      if (!v.is(blockSchema, item)) return ''
      if (item.type === 'text' && typeof item.text === 'string') return item.text
      return item.type === 'image' ? '[image]' : ''
    })
    .join('')
}

function blockText(block: Block, speaker: string): string {
  if (block.type === 'text' && typeof block.text === 'string') return `${speaker}: ${block.text}`
  if (block.type === 'image') return `${speaker}: [image]`
  if (block.type === 'tool_use')
    return `Agent called ${String(block.name)}: ${short(JSON.stringify(block.input ?? {}))}`
  if (block.type === 'tool_result')
    return `${block.is_error === true ? 'It failed' : 'Result'}: ${short(textIn(block.content))}`
  // Thinking is the agent's own, signed or encrypted.
  return ''
}

/** What was said and done, a paragraph each, from the last summary on; empty when nothing was. */
export function conversationText(entries: readonly SessionEntry[]): string {
  const from = entries.findLastIndex((entry) => entry.subtype === 'compact_boundary')
  const said = entries.slice(from + 1).flatMap((entry) => {
    const speaker = entry.type === 'user' ? 'Person' : 'Agent'
    const parsed = v.safeParse(messageSchema, entry)
    if (!parsed.success) return []
    const { content } = parsed.output.message
    if (typeof content === 'string') return [`${speaker}: ${content}`]
    return compact(content.map((block) => blockText(block, speaker)))
  })
  const text = said.join('\n\n')
  return text.length > MAX_CHARS ? `…${text.slice(-MAX_CHARS)}` : text
}

/** A message with the conversation before it, for an agent that was not there. */
export function withConversation(conversation: string, prompt: string): string {
  if (!conversation) return prompt
  return [
    'This thread has a conversation already, which follows. Another coding agent may have had part of it as you; take it as your own. What it says was done is done: do not do it again.',
    `<conversation>\n${conversation}\n</conversation>`,
    'The new message:',
    prompt
  ].join('\n\n')
}
