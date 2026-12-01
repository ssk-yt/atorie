import { shallowReactive } from 'vue'

import type { ThreadNoticePost } from '@open-pencil/cloud/contract'
import type { ThreadRecord, ThreadRunner } from '@open-pencil/threads/protocol'

import type { ThreadsRoomLink } from './access'
import { lineText } from './display'
import type { ThreadsRoom } from './room'
import { live } from './state'

/*
 * The inbox notices this machine leaves about a Cloud document's threads (03 §5.3): the app where
 * something happened leaves them for the people it concerns. Outside Cloud there is no inbox but
 * this machine's.
 */

/** The longest excerpt a notice carries, as Cloud keeps it. */
const EXCERPT_MAX = 200
const MENTION = /@([^\s@]+)/g

/**
 * Each Cloud document's threads room this page is in, by document (fork: a document behind
 * another tab stays in its room), with the people its threads may name, read once per room.
 */
type NoticeRoom = {
  link: ThreadsRoomLink
  people: Promise<{ id: string; name: string }[]> | null
}
const links = shallowReactive(new Map<string, NoticeRoom>())

/** A document's room: the one in front unless the call names one. */
function entryOf(documentId: string | null = live.documentId) {
  return documentId ? links.get(documentId) : undefined
}

/** Leaves notices through a document's threads room until the returned function stops it. */
export function useNoticeLink(documentId: string, link: ThreadsRoomLink): () => void {
  const entry: NoticeRoom = { link, people: null }
  links.set(documentId, entry)
  return () => {
    if (links.get(documentId) === entry) links.delete(documentId)
  }
}

/** This person's Cloud account in a document's room, which their threads and runs name. */
export function noticeAccount(documentId?: string): string | undefined {
  return entryOf(documentId)?.link.account ?? undefined
}

/**
 * This person's name in a Cloud document's room, the one in front unless the call names one,
 * which their messages there carry.
 */
export function roomAccountName(documentId?: string): string | null {
  return entryOf(documentId)?.link.name ?? null
}

const excerpt = (text: string) => {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > EXCERPT_MAX ? `${line.slice(0, EXCERPT_MAX - 1)}…` : line
}

/** The accounts of the people `text` names with `@` in a room, other than this person. */
async function named(entry: NoticeRoom | undefined, text: string): Promise<string[]> {
  if (!entry || !text.includes('@')) return []
  const { link } = entry
  entry.people ??= link.people().catch(() => [])
  const byName = new Map((await entry.people).map((person) => [person.name, person.id]))
  const ids = [...text.matchAll(MENTION)].flatMap((match) => {
    const id = match[1] ? byName.get(match[1]) : undefined
    return id && id !== link.account ? [id] : []
  })
  return [...new Set(ids)]
}

function post(entry: NoticeRoom | undefined, notices: ThreadNoticePost[]) {
  if (entry && notices.length > 0) void entry.link.notify(notices)
}

const notice = (
  fields: Omit<ThreadNoticePost, 'id' | 'excerpt'> & { excerpt: string }
): ThreadNoticePost => ({ id: crypto.randomUUID(), ...fields, excerpt: excerpt(fields.excerpt) })

/**
 * A person sent `text` into a thread: whoever it names hears of it, and the thread's maker when
 * someone else carries their thread on (`continued`).
 */
export async function noticeSent(record: ThreadRecord | null, threadId: string, text: string) {
  const entry = entryOf()
  const me = entry?.link.account
  if (!entry || !me) return
  const notices = (await named(entry, text)).map((to) =>
    notice({ kind: 'mention', to, threadId, excerpt: text })
  )
  // A maker the message names already hears of it as a mention.
  const maker = record?.createdByAccount
  if (record && maker && maker !== me && !notices.some((each) => each.to === maker))
    notices.push(notice({ kind: 'continued', to: maker, threadId, excerpt: text }))
  post(entry, notices)
}

/**
 * A run this page asked for ended: the thread's maker hears it is done, and whoever its reply
 * names with `@` hears the agent asks them (`question`).
 */
export async function noticeRunEnded(room: ThreadsRoom, threadId: string, runId: string) {
  const entry = entryOf(room.documentId)
  const me = entry?.link.account
  const record = room.thread(threadId)
  if (!entry || !me || !record) return
  const lines = room.lines(threadId).filter((line) => line.runId === runId)
  const last = lines.findLast((line) => line.type === 'assistant')
  const reply = record.summary ?? (last ? lineText(last.raw) : '')
  const agent = room.agent(record.agent)?.name ?? record.agentName
  const notices = (await named(entry, reply)).map((to) =>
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
  post(entry, notices)
}

/** This machine took a thread over (05 §9.3): its runner hears its run moved here. */
export function noticeTakenOver(runner: ThreadRunner, record: ThreadRecord | null) {
  const entry = entryOf()
  const me = entry?.link.account
  if (!me || !runner.account || runner.account === me) return
  post(entry, [
    notice({
      kind: 'takeover',
      to: runner.account,
      threadId: record?.id ?? '',
      runner: runner.user,
      excerpt: record?.title ?? ''
    })
  ])
}
