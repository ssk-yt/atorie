import { ref } from 'vue'

import type { ThreadNoticePost } from '@open-pencil/cloud/contract'
import type { ThreadRecord, ThreadRunner } from '@open-pencil/threads/protocol'

import type { ThreadsRoomLink } from './access'
import { lineText } from './display'
import type { ThreadsRoom } from './room'

/*
 * The inbox notices this machine leaves about a Cloud document's threads (03 §5.3): the app where
 * something happened leaves them for the people it concerns. Outside Cloud there is no inbox but
 * this machine's.
 */

/** The longest excerpt a notice carries, as Cloud keeps it. */
const EXCERPT_MAX = 200
const MENTION = /@([^\s@]+)/g

/** The open Cloud document's threads room, while this page is in one. */
let link: ThreadsRoomLink | null = null
/** The people its threads may name, read once per room. */
let people: Promise<{ id: string; name: string }[]> | null = null

/** This person's account name in that room, for what shows who they are. */
const roomName = ref<string | null>(null)

export function useNoticeLink(next: ThreadsRoomLink | null): void {
  link = next
  people = null
  roomName.value = next?.name ?? null
}

/** This person's Cloud account in the open document's room, which their threads and runs name. */
export function noticeAccount(): string | undefined {
  return link?.account ?? undefined
}

/** This person's name in the open Cloud document's room, which their messages there carry. */
export function roomAccountName(): string | null {
  return roomName.value
}

const excerpt = (text: string) => {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > EXCERPT_MAX ? `${line.slice(0, EXCERPT_MAX - 1)}…` : line
}

/** The accounts of the people `text` names with `@`, other than this person. */
async function named(text: string): Promise<string[]> {
  if (!link || !text.includes('@')) return []
  people ??= link.people().catch(() => [])
  const byName = new Map((await people).map((person) => [person.name, person.id]))
  const ids = [...text.matchAll(MENTION)].flatMap((match) => {
    const id = match[1] ? byName.get(match[1]) : undefined
    return id && id !== link?.account ? [id] : []
  })
  return [...new Set(ids)]
}

function post(notices: ThreadNoticePost[]) {
  if (link && notices.length > 0) void link.notify(notices)
}

const notice = (
  fields: Omit<ThreadNoticePost, 'id' | 'excerpt'> & { excerpt: string }
): ThreadNoticePost => ({ id: crypto.randomUUID(), ...fields, excerpt: excerpt(fields.excerpt) })

/**
 * A person sent `text` into a thread: whoever it names hears of it, and the thread's maker when
 * someone else carries their thread on (`continued`).
 */
export async function noticeSent(record: ThreadRecord | null, threadId: string, text: string) {
  const me = link?.account
  if (!link || !me) return
  const notices = (await named(text)).map((to) =>
    notice({ kind: 'mention', to, threadId, excerpt: text })
  )
  // A maker the message names already hears of it as a mention.
  const maker = record?.createdByAccount
  if (record && maker && maker !== me && !notices.some((each) => each.to === maker))
    notices.push(notice({ kind: 'continued', to: maker, threadId, excerpt: text }))
  post(notices)
}

/**
 * A run this page asked for ended: the thread's maker hears it is done, and whoever its reply
 * names with `@` hears the agent asks them (`question`).
 */
export async function noticeRunEnded(room: ThreadsRoom, threadId: string, runId: string) {
  const me = link?.account
  const record = room.thread(threadId)
  if (!link || !me || !record) return
  const lines = room.lines(threadId).filter((line) => line.runId === runId)
  const last = lines.findLast((line) => line.type === 'assistant')
  const reply = record.summary ?? (last ? lineText(last.raw) : '')
  const agent = room.agent(record.agent)?.name ?? record.agentName
  const notices = (await named(reply)).map((to) =>
    notice({ kind: 'question', to, threadId, agent, lineUuid: last?.uuid, excerpt: reply })
  )
  const maker = record.createdByAccount
  if (maker && maker !== me && !notices.some((each) => each.to === maker))
    notices.push(
      notice({
        kind: 'complete',
        to: maker,
        threadId,
        agent,
        lineUuid: last?.uuid,
        excerpt: reply || record.title
      })
    )
  post(notices)
}

/** This machine took a thread over (05 §9.3): its runner hears its run moved here. */
export function noticeTakenOver(runner: ThreadRunner, record: ThreadRecord | null) {
  if (!link?.account || !runner.account || runner.account === link.account) return
  post([
    notice({
      kind: 'takeover',
      to: runner.account,
      threadId: record?.id ?? '',
      runner: runner.user,
      excerpt: record?.title ?? ''
    })
  ])
}
