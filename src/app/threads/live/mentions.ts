import { uniq } from 'es-toolkit'

import type { CommentThread } from '@open-pencil/scene-graph'
import { readComments } from '@open-pencil/scene-graph/comments'
import { errorMessage } from '@open-pencil/std/errors'
import { randomHex } from '@open-pencil/std/random'
import type { AgentDef } from '@open-pencil/threads/protocol'

import type { EditorStore } from '@/app/editor/active-store'
import { toast } from '@/app/shell/ui'
import type { CompanionClient } from '@/app/threads/companion/client'
import { threadsLive } from '@/app/threads/enabled'
import { openThread } from '@/app/threads/mock/store'

import { threadsRunIn } from './access'
import type { ThreadsRoom } from './room'
import { companionFor, ensureLiveRoom } from './session'
import { versionBeforeLargeRun } from './versions'

/* Threads started from comments: one naming an agent (03 §6, 04 §4.1), or all open ones (FR-D06). */

/** How much of a comment a thread started from it is titled with. */
const TITLE_LENGTH = 40

/**
 * A comment's words as a thread's title: without Markdown's marks for bold, italics, strikes,
 * code, links, headings, and quotes, which a title shows as they are.
 */
export function titleText(text: string): string {
  return text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|~~)(.+?)\1/g, '$2')
    .replace(/(^|[^\w*])\*(?!\s)(.+?)\*(?!\w)/g, '$1$2')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/^\s*(#{1,6}|>)\s*/gm, '')
    .replace(/\s+/g, ' ')
    .trim()
}
const MENTION = /(^|\s)@([a-z0-9_-]{2,32})\b/gi
/** Comment mentions are links (`[@Ana](openpencil://person/…)`); their text is what counts. */
const MENTION_LINK = /\[(@[^\]]+)\]\([^)]*\)/g
const CODE_SPAN = /`[^`]*`/g

/** A comment's text as it reads: mention links as their names, code spans left out. */
function plainText(text: string): string {
  return text.replace(MENTION_LINK, '$1').replace(CODE_SPAN, ' ')
}

/** The names a comment `@`-mentions, lowercased, each once. */
export function mentionedNames(text: string): string[] {
  const names = [...plainText(text).matchAll(MENTION)].flatMap((match) =>
    match[2] ? [match[2].toLowerCase()] : []
  )
  return uniq(names)
}

/**
 * The document's agents, for the comment composer's `@` list (05 §12.2): written as plain
 * `@name`, which starts the agent's thread once the comment is sent, never as an account link.
 */
export async function mentionableAgents(store: EditorStore | null | undefined) {
  if (!threadsLive || !threadsRunIn(store)) return []
  const room = await ensureLiveRoom()
  return (room?.agents() ?? []).map((agent) => ({
    id: `agent-${agent.name}`,
    name: agent.name,
    image: null,
    plain: true
  }))
}

/** A comment entry a thread starts from: the comment itself or one of its replies. */
interface CommentEntry {
  id: string
  text: string
  author: string
}

interface StartAt {
  store: EditorStore
  room: ThreadsRoom
  client: CompanionClient
}

/** The document's threads and the Companion, ready to start threads in, or null. */
async function threadsFor(store: EditorStore): Promise<StartAt | null> {
  if (!threadsLive || !threadsRunIn(store)) return null
  const room = await ensureLiveRoom()
  if (!room) return null
  const client = await companionFor(room.documentId)
  if (!client) {
    toast.warning('Companion に繋がらないため、コメントからスレッドを始められません')
    return null
  }
  return { store, room, client }
}

/**
 * Starts `agent`'s thread for a comment entry, about the comment's layer and quoting it, so the
 * agent sees what was asked; an entry never starts a second thread for the same agent.
 */
async function startCommentThread(
  at: StartAt,
  agent: AgentDef,
  comment: CommentThread,
  entry: CommentEntry,
  starter: string
): Promise<boolean> {
  const { store, room, client } = at
  const already = room
    .threads()
    .some(
      (thread) =>
        thread.agent === agent.id &&
        thread.origin.kind === 'comment' &&
        thread.origin.entry === entry.id
    )
  if (already) return false
  const id = `t_${randomHex(8)}`
  const layers = comment.nodeId ? [comment.nodeId] : []
  const quoted = plainText(entry.text).trim()
  try {
    const title = titleText(quoted).slice(0, TITLE_LENGTH)
    await versionBeforeLargeRun(store, room, {
      threadId: id,
      agent,
      title,
      anchors: layers
    })
    await client.request('threads.create', {
      documentId: room.documentId,
      id,
      agent: agent.id,
      anchors: layers,
      page: comment.pageId,
      origin: { kind: 'comment', thread: comment.id, entry: entry.id },
      title,
      author: starter,
      firstMessage: {
        text: `${entry.author} のコメントに取り組んでください。\n\n> ${quoted}`,
        layers,
        comments: [comment.id]
      },
      trigger: 'mention'
    })
    return true
  } catch (error) {
    const reason = errorMessage(error)
    toast.error(`${agent.name} のスレッドを始められません: ${reason}`)
    return false
  } finally {
    if (room.thread(id)) openThread(id)
  }
}

/**
 * Starts a thread for each agent a comment just written here names (`source: 'local'`): only
 * the person's own comment starts one, on their machine; those others or agents write do not.
 */
export async function startThreadsFromComment(
  store: EditorStore,
  comment: CommentThread,
  entry: CommentEntry
): Promise<void> {
  const names = mentionedNames(entry.text)
  if (names.length === 0) return
  const at = await threadsFor(store)
  const agents = at?.room.agents().filter((agent) => names.includes(agent.name.toLowerCase()))
  if (!at || !agents?.length) return
  for (const agent of agents) await startCommentThread(at, agent, comment, entry, entry.author)
}

/**
 * Starts a thread with the document's default agent for every open comment that has none yet
 * (FR-D06); the scheduler runs as many at once as this machine allows. Returns how many started.
 */
export async function startThreadsForOpenComments(store: EditorStore, me: string): Promise<number> {
  const at = await threadsFor(store)
  if (!at) return 0
  const agent = at.room.agent(at.room.config().defaultAgent) ?? at.room.agents().at(0)
  if (!agent) return 0
  const handled = new Set(
    at.room
      .threads()
      .flatMap((thread) => (thread.origin.kind === 'comment' ? [thread.origin.thread] : []))
  )
  const open = readComments(store.graph).filter(
    (comment) => !comment.resolved && !comment.deleted && !handled.has(comment.id)
  )
  let started = 0
  for (const comment of open) {
    const entry = { id: comment.id, text: comment.text, author: comment.author }
    if (await startCommentThread(at, agent, comment, entry, me)) started++
  }
  return started
}
