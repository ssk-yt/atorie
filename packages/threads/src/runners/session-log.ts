import type { CanUseTool, RunUsage, SessionEntry, SessionOptions } from './types'

/** A piece of a tool's result, as MCP and ACP both write it. */
export type ResultPart =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mediaType: string }

export interface FinishedCall {
  id: string
  name: string
  input: unknown
  ok: boolean
  result: ResultPart[]
}

/** What a tool's result summary keeps of its text. */
const SUMMARY_LENGTH = 160

const imageBlock = (mediaType: string, data: string) => ({
  type: 'image',
  source: { type: 'base64', media_type: mediaType, data }
})

/** An ID as the Claude API takes a tool call's, whatever the other CLI's looks like. */
const callId = (id: string) => id.replaceAll(/[^\w-]/g, '_').slice(0, 64)

/**
 * Writes what a CLI other than Claude Code says and does to the thread's shared transcript, in the
 * lines Claude Code writes: the app shows them, and any of the CLIs goes on from them, whichever
 * wrote them (03 §3.4). A tool call is written with its result, once it has one, so the
 * transcript never holds a call nothing answered, which Claude's API refuses.
 */
export function createSessionLog(options: SessionOptions, model: () => string) {
  let parentUuid: string | null = null
  /** While the agent summarizes: what it says is kept here rather than shown or shared. */
  let aside: string[] | null = null

  function write(entry: Pick<SessionEntry, 'type'> & Record<string, unknown>) {
    const uuid = crypto.randomUUID()
    const line: SessionEntry = {
      parentUuid,
      isSidechain: false,
      userType: 'external',
      cwd: options.cwd,
      sessionId: options.sessionId,
      version: '0.0.0',
      uuid,
      timestamp: new Date().toISOString(),
      ...entry
    }
    parentUuid = uuid
    // The thread keeps them in order and says when they cannot be shared (`process-io.ts`).
    void options.transcript.append([line]).catch(() => undefined)
  }
  const user = (content: unknown[], extra: Record<string, unknown> = {}) =>
    write({ type: 'user', message: { role: 'user', content }, ...extra })
  const assistant = (content: unknown[]) =>
    write({
      type: 'assistant',
      message: {
        id: `msg_${crypto.randomUUID().replaceAll('-', '')}`,
        type: 'message',
        role: 'assistant',
        model: model(),
        content,
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 0, output_tokens: 0 }
      }
    })

  const canUseTool: CanUseTool = (name, input, context) =>
    aside
      ? Promise.resolve({ behavior: 'deny', message: 'Write the summary only, with no tools.' })
      : options.canUseTool(name, input, context)

  return {
    canUseTool,
    person(text: string, images: { mediaType: string; data: string }[]) {
      user([
        ...images.map((image) => imageBlock(image.mediaType, image.data)),
        { type: 'text', text }
      ])
    },
    delta(id: string, kind: 'text' | 'thinking', text: string) {
      if (!aside) options.events.delta(id, kind, text)
    },
    said(text: string) {
      if (!text.trim()) return
      if (aside) aside.push(text)
      else assistant([{ type: 'text', text }])
    },
    called(id: string, name: string, input: unknown) {
      if (!aside) options.events.toolCalled(callId(id), name, input)
    },
    finished(call: FinishedCall) {
      if (aside) return
      const id = callId(call.id)
      const text = call.result.map((part) => (part.type === 'text' ? part.text : '')).join('')
      options.events.toolResult(id, call.ok, text.slice(0, SUMMARY_LENGTH))
      assistant([{ type: 'tool_use', id, name: call.name, input: call.input ?? {} }])
      user([
        {
          type: 'tool_result',
          tool_use_id: id,
          is_error: !call.ok,
          content: call.result.map((part) =>
            part.type === 'text' ? part : imageBlock(part.mediaType, part.data)
          )
        }
      ])
    },
    usage: (report: RunUsage) => options.events.usage(report),
    /** Has what the agent says from here on kept aside, until `takeAside`. */
    setAside() {
      aside = []
    },
    takeAside(): string {
      const text = aside?.join('\n\n') ?? ''
      aside = null
      return text.trim()
    },
    /** The conversation goes on from a summary: nothing before it is read again. */
    summarized(summary: string) {
      write({
        type: 'system',
        subtype: 'compact_boundary',
        content: 'Conversation compacted',
        isMeta: false,
        level: 'info',
        compactMetadata: { trigger: 'auto', preTokens: 0 }
      })
      user([{ type: 'text', text: summary }], {
        isCompactSummary: true,
        isVisibleInTranscriptOnly: true
      })
    }
  }
}

export type SessionLog = ReturnType<typeof createSessionLog>
