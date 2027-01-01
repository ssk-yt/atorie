import * as v from 'valibot'

import type { SceneGraph } from '@open-pencil/scene-graph'
import { randomHex } from '@open-pencil/std/random'
import { RPC_ERROR, type ThreadRecord } from '@open-pencil/threads/protocol'

import { toast } from '@/app/shell/ui'
import type { MockLine } from '@/app/threads/mock/store'

import { displayLines } from './display'
import { threadsDocumentStore } from './documents'
import { islandOf } from './islands'
import type { ThreadsRoom } from './room'
import { companionFor } from './session'

/*
 * What a thread's agent does with other threads (03 §1.2, 04 §4.5): start one with another agent,
 * send any thread a message, and read the threads. Every thread can message every other; a message
 * counts one hop more than the one its sender's run answers, up to the document's limit.
 */

/** How much of a prompt a thread started from it is titled with. */
const TITLE_LENGTH = 40

const startSchema = v.object({
  agent: v.string(),
  anchors: v.array(v.string()),
  page: v.string(),
  prompt: v.string(),
  title: v.optional(v.string())
})
const postSchema = v.object({ id: v.string(), text: v.string() })
const listSchema = v.object({
  node: v.optional(v.string()),
  state: v.optional(v.string()),
  started_by: v.optional(v.string()),
  include_archived: v.optional(v.boolean())
})
const getSchema = v.object({ id: v.string(), lines: v.optional(v.number()) })

/** The hop a message the thread sends now carries: one more than the message its run answers. */
export function nextHop(room: ThreadsRoom, threadId: string): number {
  const asked = room
    .lines(threadId)
    .findLast((line) => line.type === 'user' && line.author !== undefined)
  return (asked?.via?.hop ?? 0) + 1
}

/** A send past the document's hop limit is refused, and the person is told (FR-D04). */
function pastHopLimit(room: ThreadsRoom, from: ThreadRecord, hop: number, to: string) {
  const { maxHops } = room.config()
  if (hop <= maxHops) return null
  toast.warning(
    `${from.agentName} から ${to} への送信を止めました(ホップ上限 ${maxHops} に達しました)`
  )
  return {
    error: 'hop_limit',
    detail: `This exchange has passed between agents ${maxHops} times, the document's limit. Stop and tell the person what is left.`
  }
}

/** The name a thread's agent goes by now, else the one it started with. */
function agentNameOf(room: ThreadsRoom, record: ThreadRecord): string {
  return room.agent(record.agent)?.name ?? record.agentName
}

/** Whether a thread's agent may work with other threads than its own. */
export function mayUseThreads(room: ThreadsRoom, record: ThreadRecord): boolean {
  return room.agent(record.agent)?.abilities.includes('threads') ?? false
}

/**
 * Why a thread cannot start on `page` with `anchors`, or null: the page must be one of the
 * document's, and the anchors on it, so the agent's calls and its window land where its layers are.
 */
export function threadPageRefusal(
  graph: SceneGraph,
  page: string,
  anchors: readonly string[]
): string | null {
  if (graph.getNode(page)?.type !== 'CANVAS') {
    const pages = graph
      .getPages()
      .map((node) => `${node.name} (${node.id})`)
      .join(', ')
    return `There is no page "${page}". Pages: ${pages}`
  }
  const away = anchors.filter((id) => graph.getNode(id) && graph.pageOf(id) !== page)
  if (away.length === 0) return null
  return `Layers ${away.join(', ')} are not on page "${page}": give the page they are on, or anchors on this page`
}

async function startThread(room: ThreadsRoom, caller: ThreadRecord, args: unknown) {
  const input = v.parse(startSchema, args)
  const graph = threadsDocumentStore(room.documentId)?.graph
  const refusal = graph ? threadPageRefusal(graph, input.page, input.anchors) : null
  if (refusal) return { error: refusal }
  const agents = room.agents()
  const agent = agents.find((candidate) => candidate.name === input.agent)
  if (!agent) {
    const names = agents.map((candidate) => candidate.name).join(', ')
    return { error: `There is no agent "${input.agent}". Agents: ${names}` }
  }
  const hop = nextHop(room, caller.id)
  const refused = pastHopLimit(room, caller, hop, agent.name)
  if (refused) return refused
  const client = await companionFor(room.documentId)
  if (!client) return { error: 'The Companion is not connected.' }
  const id = `t_${randomHex(8)}`
  const firstLine = input.prompt.split('\n')[0] ?? ''
  await client.request('threads.create', {
    documentId: room.documentId,
    id,
    agent: agent.id,
    anchors: input.anchors,
    page: input.page,
    origin: { kind: 'thread', thread: caller.id },
    title: input.title ?? firstLine.slice(0, TITLE_LENGTH),
    author: agentNameOf(room, caller),
    firstMessage: { text: input.prompt },
    trigger: 'message',
    via: { thread: caller.id, hop }
  })
  return { id, state: 'active' }
}

const lockedSchema = v.object({ code: v.literal(RPC_ERROR.locked) })

async function postToThread(room: ThreadsRoom, caller: ThreadRecord, args: unknown) {
  const input = v.parse(postSchema, args)
  const target = room.thread(input.id)
  if (!target) return { error: `There is no thread ${input.id}.` }
  if (target.id === caller.id) return { error: 'A thread cannot message itself.' }
  const hop = nextHop(room, caller.id)
  const refused = pastHopLimit(room, caller, hop, agentNameOf(room, target))
  if (refused) return refused
  const client = await companionFor(room.documentId)
  if (!client) return { error: 'The Companion is not connected.' }
  try {
    await client.request('threads.send', {
      documentId: room.documentId,
      id: target.id,
      author: agentNameOf(room, caller),
      message: { text: input.text },
      trigger: 'message',
      via: { thread: caller.id, hop },
      // A thread running now takes it once its run ends.
      mode: 'queue'
    })
  } catch (error) {
    if (v.is(lockedSchema, error)) return { error: 'locked', runner: target.runner }
    throw error
  }
  return { ok: true }
}

/** The person or the thread that started a thread. */
const startedBy = ({ origin, createdBy }: ThreadRecord) =>
  origin.kind === 'thread' ? origin.thread : createdBy

/** A thread as `list_threads` gives it. */
function summaryOf(room: ThreadsRoom, record: ThreadRecord) {
  const store = threadsDocumentStore(room.documentId)
  return {
    id: record.id,
    agent: agentNameOf(room, record),
    title: record.title,
    state: record.state,
    summary: record.summary,
    anchors: record.anchors,
    island: store ? islandOf(room, store, record) : undefined,
    startedBy: startedBy(record),
    updatedAt: record.updatedAt
  }
}

function listThreads(room: ThreadsRoom, args: unknown) {
  const input = v.parse(listSchema, args)
  const threads = room.threads().filter((record) => {
    if (record.archived && !input.include_archived) return false
    if (input.node && !record.anchors.includes(input.node)) return false
    if (input.state && record.state !== input.state) return false
    return !input.started_by || startedBy(record) === input.started_by
  })
  return {
    threads: threads.map((record) => summaryOf(room, record)),
    agents: room.agents().map((agent) => agent.name)
  }
}

/** How many lines `get_thread` gives when not asked. */
const DEFAULT_LINES = 20

function getThread(room: ThreadsRoom, args: unknown) {
  const input = v.parse(getSchema, args)
  const record = room.thread(input.id)
  if (!record) return { error: `There is no thread ${input.id}.` }
  const name = agentNameOf(room, record)
  const kindOf = (line: MockLine) => {
    if (line.role === 'assistant') return 'agent'
    return line.fromThread ? 'relayed' : line.role
  }
  const lines = displayLines(room.lines(record.id), name).map((line) => ({
    kind: kindOf(line),
    author: line.author,
    text: line.text ?? '',
    tools: line.tools?.map((tool) => tool.name),
    fromThread: line.fromThread
  }))
  return { ...summaryOf(room, record), lines: lines.slice(-(input.lines ?? DEFAULT_LINES)) }
}

/** The thread tools answered here; `set_thread_summary` is answered beside them (`tools.ts`). */
export const RELAY_TOOLS: ReadonlySet<string> = new Set([
  'start_thread',
  'post_to_thread',
  'list_threads',
  'get_thread'
])

/** Answers a thread tool other than `set_thread_summary` for the thread `caller`. */
export async function answerRelayTool(
  room: ThreadsRoom,
  caller: ThreadRecord,
  name: string,
  args: unknown
): Promise<unknown> {
  if (name === 'list_threads') return listThreads(room, args)
  if (name === 'get_thread') return getThread(room, args)
  if (!mayUseThreads(room, caller))
    return { error: `The agent ${caller.agentName} may not work with other threads.` }
  if (name === 'start_thread') return startThread(room, caller, args)
  return postToThread(room, caller, args)
}
