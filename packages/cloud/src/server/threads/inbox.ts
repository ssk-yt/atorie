import { THREAD_NOTICES_PER_DAY, type InboxItem, type ThreadNoticePost } from '#cloud/contract'
import { commentExcerpt } from '#cloud/server/comments/notify'
import { userIdText, type CloudDatabase } from '#cloud/server/db'
import {
  canEditDocument,
  resolveDocumentAccess,
  resolveDocumentCommentAccess
} from '#cloud/server/documents/access'
import { DocumentNotFoundError } from '#cloud/server/documents/errors'
import { uniq } from 'es-toolkit'
import type { Insertable, Kysely } from 'kysely'

import { DAY_MS } from '@open-pencil/std/timing'

import { readsThreads } from './access'

/** How long a notice stays in the inbox before the cleanup drops it. */
export const THREAD_NOTICE_RETENTION_MS = 90 * DAY_MS
/** The most items an inbox answers with, newest first. */
const INBOX_ITEMS = 100
/** Unread items are counted up to this many. */
const UNREAD_COUNT_MAX = 99

/**
 * Kinds that say where a thread stands: a newer unread one about the same thread takes the place
 * of the older, so a thread run again and again stays one item. Mentions and questions each count.
 */
const STANDING_KINDS: ReadonlySet<ThreadNoticePost['kind']> = new Set([
  'complete',
  'continued',
  'takeover'
])

/** The sender left more notices today than its budget allows. */
export class ThreadNoticeBudgetError extends Error {
  constructor() {
    super('Too many thread notices today')
    this.name = 'ThreadNoticeBudgetError'
  }
}

type Sender = { id: string; name: string; image: string | null }

/** The oldest moment an inbox still shows. */
const retained = () => new Date(Date.now() - THREAD_NOTICE_RETENTION_MS)

/**
 * People's inboxes (docs/03 §5.3, docs/06 §1.2): the notices apps leave each other about a
 * document's threads, beside the comments that name someone or answer their comment threads.
 */
export function createThreadInboxService(database: Kysely<CloudDatabase>) {
  async function senders(ids: readonly string[]): Promise<Map<string, Sender>> {
    if (ids.length === 0) return new Map()
    const rows = await database
      .selectFrom('user')
      .select((expression) => [userIdText(expression).as('id'), 'user.name', 'user.image'])
      .where(userIdText, 'in', uniq(ids))
      .execute()
    return new Map(rows.map((row) => [row.id, { ...row, image: row.image ?? null }]))
  }

  /** Thread notices for `userId` in documents whose threads they may still read. */
  async function threadItems(userId: string, since: Date) {
    const rows = await database
      .selectFrom('threadNotice')
      .innerJoin('document', 'document.id', 'threadNotice.documentId')
      .select([
        'threadNotice.id',
        'threadNotice.documentId',
        'document.name as documentName',
        'threadNotice.senderId',
        'threadNotice.kind',
        'threadNotice.threadId',
        'threadNotice.lineUuid',
        'threadNotice.agent',
        'threadNotice.runnerName',
        'threadNotice.excerpt',
        'threadNotice.createdAt',
        'threadNotice.readAt'
      ])
      .where('threadNotice.recipientId', '=', userId)
      .where('threadNotice.createdAt', '>', since)
      .where('document.deletedAt', 'is', null)
      .where('document.disabledAt', 'is', null)
      .orderBy('threadNotice.createdAt', 'desc')
      .limit(INBOX_ITEMS)
      .execute()
    const readable = new Map<string, boolean>()
    for (const documentId of uniq(rows.map((row) => row.documentId)))
      readable.set(documentId, await readsThreads(database, userId, documentId))
    return rows.filter((row) => readable.get(row.documentId))
  }

  /** Comments that name `userId`, or answer a comment thread they wrote in, in readable documents. */
  async function commentItems(userId: string, since: Date) {
    const base = database
      .selectFrom('comment')
      .innerJoin('commentThread', 'commentThread.id', 'comment.threadId')
      .innerJoin('document', 'document.id', 'commentThread.documentId')
      .leftJoin('commentRead', (join) =>
        join
          .onRef('commentRead.threadId', '=', 'comment.threadId')
          .on('commentRead.userId', '=', userId)
      )
      .select([
        'comment.id',
        'comment.threadId',
        'comment.authorId',
        'comment.body',
        'comment.createdAt',
        'commentThread.documentId',
        'document.name as documentName',
        'commentRead.readAt'
      ])
      .where('comment.createdAt', '>', since)
      .where('comment.authorId', 'is not', null)
      .where('comment.authorId', '!=', userId)
      .where('document.deletedAt', 'is', null)
      .where('document.disabledAt', 'is', null)
      .orderBy('comment.createdAt', 'desc')
      .limit(INBOX_ITEMS)
    const mentions = await base
      .innerJoin('commentMention', 'commentMention.commentId', 'comment.id')
      .where('commentMention.userId', '=', userId)
      .execute()
    const named = new Set(mentions.map((row) => row.id))
    const replies = (
      await base
        .where((expression) =>
          expression.exists(
            expression
              .selectFrom('comment as mine')
              .select('mine.id')
              .whereRef('mine.threadId', '=', 'comment.threadId')
              .where('mine.authorId', '=', userId)
              .whereRef('mine.createdAt', '<', 'comment.createdAt')
          )
        )
        .execute()
    ).filter((row) => !named.has(row.id))
    const rows = [
      ...mentions.map((row) => ({ ...row, kind: 'mention' as const })),
      ...replies.map((row) => ({ ...row, kind: 'reply' as const }))
    ]
    const readable = new Map<string, boolean>()
    for (const documentId of uniq(rows.map((row) => row.documentId)))
      readable.set(documentId, !!(await resolveDocumentCommentAccess(database, userId, documentId)))
    return rows.filter((row) => readable.get(row.documentId))
  }

  /** Of `ids`, the comment threads in documents whose comments `userId` may read. */
  async function readableCommentThreads(userId: string, ids: readonly string[]) {
    if (ids.length === 0) return []
    const rows = await database
      .selectFrom('commentThread')
      .select(['id', 'documentId'])
      .where('id', 'in', uniq(ids))
      .execute()
    const kept: string[] = []
    for (const row of rows)
      if (await resolveDocumentCommentAccess(database, userId, row.documentId)) kept.push(row.id)
    return kept
  }

  return {
    /**
     * Leaves notices from `senderId` about the document's threads (`POST /documents/:id/inbox`):
     * only someone who may edit it sends, each recipient must be able to read its threads, and a
     * notice sent again lands once, and one about where a thread stands replaces the unread one before
     * it. Past the sender's daily budget, nothing lands.
     */
    async post(senderId: string, documentId: string, items: readonly ThreadNoticePost[]) {
      const access = await resolveDocumentAccess(database, senderId, documentId)
      if (!access) throw new DocumentNotFoundError()
      if (!canEditDocument(access)) throw new DocumentNotFoundError()
      const sent = await database
        .selectFrom('threadNotice')
        .select((expression) => expression.fn.countAll<number>().as('count'))
        .where('senderId', '=', senderId)
        .where('createdAt', '>', new Date(Date.now() - DAY_MS))
        .executeTakeFirstOrThrow()
      if (Number(sent.count) + items.length > THREAD_NOTICES_PER_DAY)
        throw new ThreadNoticeBudgetError()
      const readers = new Map<string, boolean>()
      const kept: Insertable<CloudDatabase['threadNotice']>[] = []
      for (const item of items) {
        if (item.to === senderId) continue
        if (!readers.has(item.to))
          readers.set(item.to, await readsThreads(database, item.to, documentId))
        if (!readers.get(item.to)) continue
        kept.push({
          id: item.id,
          documentId,
          recipientId: item.to,
          senderId,
          kind: item.kind,
          threadId: item.threadId,
          lineUuid: item.lineUuid ?? null,
          agent: item.agent ?? null,
          runnerName: item.runner ?? null,
          excerpt: item.excerpt
        })
      }
      if (kept.length > 0)
        await database.transaction().execute(async (trx) => {
          for (const item of kept.filter((each) => STANDING_KINDS.has(each.kind)))
            await trx
              .deleteFrom('threadNotice')
              .where('documentId', '=', documentId)
              .where('recipientId', '=', item.recipientId)
              .where('threadId', '=', item.threadId)
              .where('kind', '=', item.kind)
              .where('readAt', 'is', null)
              .where('id', '!=', item.id)
              .execute()
          await trx
            .insertInto('threadNotice')
            .values(kept)
            .onConflict((conflict) => conflict.column('id').doNothing())
            .execute()
        })
      return { delivered: kept.length }
    },

    /** `userId`'s inbox, newest first, with how many are unread (`GET /inbox`). */
    async list(userId: string, options: { since?: Date } = {}) {
      const oldest = retained()
      const since = options.since && options.since > oldest ? options.since : oldest
      const [notices, comments] = await Promise.all([
        threadItems(userId, since),
        commentItems(userId, since)
      ])
      const people = await senders([
        ...notices.map((row) => row.senderId),
        ...comments.flatMap((row) => (row.authorId ? [row.authorId] : []))
      ])
      const unknown: Sender = { id: '', name: '', image: null }
      const items: InboxItem[] = [
        ...notices.map((row) => ({
          source: 'thread' as const,
          id: row.id,
          documentId: row.documentId,
          documentName: row.documentName,
          sender: people.get(row.senderId) ?? { ...unknown, id: row.senderId },
          excerpt: row.excerpt,
          createdAt: new Date(row.createdAt).toISOString(),
          read: row.readAt !== null,
          kind: row.kind,
          threadId: row.threadId,
          lineUuid: row.lineUuid,
          agent: row.agent,
          runner: row.runnerName
        })),
        ...comments.map((row) => ({
          source: 'comment' as const,
          id: row.id,
          documentId: row.documentId,
          documentName: row.documentName,
          sender: people.get(row.authorId ?? '') ?? unknown,
          excerpt: commentExcerpt(row.body),
          createdAt: new Date(row.createdAt).toISOString(),
          read: row.readAt !== null && new Date(row.readAt) >= new Date(row.createdAt),
          kind: row.kind,
          commentThreadId: row.threadId,
          commentId: row.id
        }))
      ]
        .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, INBOX_ITEMS)
      const unread = Math.min(UNREAD_COUNT_MAX, items.filter((item) => !item.read).length)
      return { items, unread }
    },

    /** Marks `userId`'s notices read, and the comment threads named, or everything. */
    async read(
      userId: string,
      input: { notices: string[]; commentThreads: string[] } | { all: true }
    ) {
      const readAt = new Date()
      const all = 'all' in input
      let notices = database
        .updateTable('threadNotice')
        .set({ readAt })
        .where('recipientId', '=', userId)
        .where('readAt', 'is', null)
      if (!all) notices = notices.where('id', 'in', input.notices)
      if (all || input.notices.length > 0) await notices.execute()
      const threads = all
        ? uniq((await commentItems(userId, retained())).map((row) => row.threadId))
        : await readableCommentThreads(userId, input.commentThreads)
      for (const threadId of threads) {
        await database
          .insertInto('commentRead')
          .values({ userId, threadId, readAt })
          .onConflict((conflict) =>
            conflict
              .columns(['userId', 'threadId'])
              .doUpdateSet({ readAt })
              .where('commentRead.readAt', '<', readAt)
          )
          .execute()
      }
    },

    /** Drops notices past their retention, for the cleanup pass. */
    async cleanupOld(before: Date): Promise<number> {
      const result = await database
        .deleteFrom('threadNotice')
        .where('createdAt', '<', before)
        .executeTakeFirst()
      return Number(result.numDeletedRows)
    }
  }
}

export type ThreadInboxService = ReturnType<typeof createThreadInboxService>
