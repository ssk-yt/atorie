import { afterEach, describe, expect, test } from 'bun:test'

import { createCloudTestDatabase } from '#cloud-tests/helpers/database'
import { THREAD_NOTICES_PER_DAY, type ThreadNoticePost } from '#cloud/contract'
import { createCommentService } from '#cloud/server'
import { DocumentNotFoundError } from '#cloud/server/documents'
import { releaseUnusedImages } from '#cloud/server/documents/images'
import {
  createThreadAccessService,
  createThreadAttachmentService,
  createThreadInboxService,
  ThreadNoticeBudgetError,
  ThreadVisibilityForbiddenError
} from '#cloud/server/threads'

const opened: { close(): Promise<void> }[] = []
afterEach(async () => {
  for (const runtime of opened.splice(0)) await runtime.close()
})

const THREAD = 't_0123456789abcdef'

/** A workspace where Ana runs it, Ben only views, Cy edits, and Dee is someone else entirely. */
async function seed() {
  const runtime = await createCloudTestDatabase()
  opened.push(runtime)
  const people = {
    ana: crypto.randomUUID(),
    ben: crypto.randomUUID(),
    cy: crypto.randomUUID(),
    dee: crypto.randomUUID()
  }
  await runtime.database
    .insertInto('user')
    .values(
      Object.entries(people).map(([name, id]) => ({
        id,
        name: name[0]?.toUpperCase() + name.slice(1),
        email: `${name}@example.com`,
        emailVerified: true,
        image: null
      }))
    )
    .execute()
  const workspaceId = crypto.randomUUID()
  const documentId = crypto.randomUUID()
  await runtime.database
    .insertInto('workspace')
    .values({
      id: workspaceId,
      name: 'Studio',
      slug: `studio-${workspaceId}`,
      createdBy: people.ana,
      ownerId: people.ana
    })
    .execute()
  await runtime.database
    .insertInto('workspaceMember')
    .values([
      { workspaceId, userId: people.ana, role: 'admin' },
      { workspaceId, userId: people.ben, role: 'viewer' },
      { workspaceId, userId: people.cy, role: 'editor' }
    ])
    .execute()
  await runtime.database
    .insertInto('document')
    .values({ id: documentId, workspaceId, name: 'Homepage', createdBy: people.ana })
    .execute()
  const narrowed: string[] = []
  const access = createThreadAccessService(runtime.database, {
    onNarrowed: (id) => narrowed.push(id)
  })
  const inbox = createThreadInboxService(runtime.database)
  const attachments = createThreadAttachmentService(runtime.database)
  return { runtime, people, workspaceId, documentId, access, inbox, attachments, narrowed }
}

const notice = (to: string, fields: Partial<ThreadNoticePost> = {}): ThreadNoticePost => ({
  id: crypto.randomUUID(),
  kind: 'complete',
  to,
  threadId: THREAD,
  excerpt: 'The button is blue now.',
  ...fields
})

describe('who reads a document’s threads (docs/06 §2.0)', () => {
  test('editors always; viewers once shown; only editors change it, and narrowing is told', async () => {
    const { access, people, documentId, narrowed } = await seed()
    expect(await access.access(people.ben, documentId)).toEqual({
      visible: false,
      visibility: 'editors',
      canChange: false
    })
    expect(access.setVisibility(people.ben, documentId, 'viewers')).rejects.toBeInstanceOf(
      ThreadVisibilityForbiddenError
    )
    await access.setVisibility(people.cy, documentId, 'viewers')
    expect((await access.access(people.ben, documentId)).visible).toBe(true)
    expect(narrowed).toEqual([])
    await access.setVisibility(people.ana, documentId, 'editors')
    expect(narrowed).toEqual([documentId])
    expect(access.access(people.dee, documentId)).rejects.toBeInstanceOf(DocumentNotFoundError)
  })
})

describe('thread notices (docs/03 §5.3)', () => {
  test('reach only people who may read the threads, once each, from someone who may edit', async () => {
    const { inbox, access, people, documentId } = await seed()
    const again = notice(people.cy)
    const sent = await inbox.post(people.ana, documentId, [
      again,
      again,
      notice(people.ben),
      notice(people.dee),
      notice(people.ana)
    ])
    expect(sent.delivered).toBe(2)
    expect((await inbox.list(people.cy)).items).toHaveLength(1)
    expect((await inbox.list(people.ben)).items).toHaveLength(0)
    expect((await inbox.list(people.dee)).items).toHaveLength(0)
    expect(inbox.post(people.ben, documentId, [notice(people.cy)])).rejects.toBeInstanceOf(
      DocumentNotFoundError
    )
    // Shown to viewers: Ben's land, and stop showing once they are for editors again.
    await access.setVisibility(people.ana, documentId, 'viewers')
    await inbox.post(people.cy, documentId, [notice(people.ben, { kind: 'mention' })])
    expect((await inbox.list(people.ben)).items).toHaveLength(1)
    await access.setVisibility(people.ana, documentId, 'editors')
    expect((await inbox.list(people.ben)).items).toHaveLength(0)
  })

  test('list newest first with the sender and document, and are marked read', async () => {
    const { inbox, people, documentId } = await seed()
    const first = notice(people.cy, { kind: 'continued', lineUuid: 'line-1', runner: 'Ana' })
    await inbox.post(people.ana, documentId, [first])
    const listed = await inbox.list(people.cy)
    expect(listed.unread).toBe(1)
    expect(listed.items[0]).toMatchObject({
      source: 'thread',
      id: first.id,
      kind: 'continued',
      documentName: 'Homepage',
      sender: { id: people.ana, name: 'Ana' },
      threadId: THREAD,
      lineUuid: 'line-1',
      runner: 'Ana',
      read: false
    })
    await inbox.read(people.cy, { notices: [first.id], commentThreads: [] })
    expect((await inbox.list(people.cy)).unread).toBe(0)
    expect((await inbox.list(people.cy)).items[0]?.read).toBe(true)
  })

  test('about where a thread stands replace the unread one before; mentions each stay', async () => {
    const { inbox, people, documentId } = await seed()
    const read = notice(people.cy, { excerpt: 'first' })
    await inbox.post(people.ana, documentId, [read])
    await inbox.read(people.cy, { notices: [read.id], commentThreads: [] })
    await inbox.post(people.ana, documentId, [
      notice(people.cy, { excerpt: 'second' }),
      notice(people.cy, { kind: 'mention', excerpt: '@Cy one' })
    ])
    const latest = notice(people.cy, { excerpt: 'third' })
    await inbox.post(people.ana, documentId, [
      latest,
      notice(people.cy, { kind: 'mention', excerpt: '@Cy two' }),
      notice(people.cy, { threadId: 't_fedcba9876543210', excerpt: 'elsewhere' })
    ])
    const { items, unread } = await inbox.list(people.cy)
    expect(items.map((item) => item.excerpt).toSorted()).toEqual(
      ['@Cy one', '@Cy two', 'elsewhere', 'first', 'third'].toSorted()
    )
    expect(unread).toBe(4)
  })

  test('stop past the sender’s daily budget, and go once past their retention', async () => {
    const { runtime, inbox, people, documentId } = await seed()
    await runtime.database
      .insertInto('threadNotice')
      .values(
        Array.from({ length: THREAD_NOTICES_PER_DAY }, () => ({
          id: crypto.randomUUID(),
          documentId,
          recipientId: people.cy,
          senderId: people.ana,
          kind: 'complete' as const,
          threadId: THREAD,
          excerpt: 'done'
        }))
      )
      .execute()
    expect(inbox.post(people.ana, documentId, [notice(people.cy)])).rejects.toBeInstanceOf(
      ThreadNoticeBudgetError
    )
    expect(await inbox.cleanupOld(new Date(Date.now() + 1000))).toBe(THREAD_NOTICES_PER_DAY)
  })

  test('come with the comments that name the person or answer their comment thread', async () => {
    const { runtime, inbox, people, documentId } = await seed()
    const comments = createCommentService(runtime.database)
    const pin = {
      pageId: '0:1',
      pageName: 'Page 1',
      nodeId: null,
      nodeName: null,
      offsetX: null,
      offsetY: null,
      x: 0,
      y: 0
    }
    const thread = await comments.createThread(await comments.forMember(people.cy, documentId), {
      ...pin,
      body: 'Is this the right blue?',
      mentions: []
    })
    await comments.reply(await comments.forMember(people.ana, documentId), thread.id, {
      body: '@Cy yes, and @Ben have a look',
      mentions: [people.cy, people.ben]
    })
    const cy = await inbox.list(people.cy)
    expect(cy.items.map((item) => [item.source, item.kind])).toEqual([['comment', 'mention']])
    const ben = await inbox.list(people.ben)
    expect(ben.items.map((item) => [item.source, item.kind])).toEqual([['comment', 'mention']])
    await inbox.read(people.cy, { notices: [], commentThreads: [thread.id] })
    expect((await inbox.list(people.cy)).unread).toBe(0)
  })
})

describe('thread attachments (docs/06 §1.3)', () => {
  test('keep the workspace images the threads hold through the cleanup of unused ones', async () => {
    const { runtime, attachments, people, workspaceId, documentId } = await seed()
    const held = 'a'.repeat(43) + '='
    const loose = 'b'.repeat(43) + '='
    for (const checksum of [held, loose]) {
      const objectId = crypto.randomUUID()
      await runtime.database
        .insertInto('storageObject')
        .values({
          id: objectId,
          objectKey: `images/${objectId}`,
          checksum,
          byteSize: 10,
          contentType: 'application/octet-stream'
        })
        .execute()
      await runtime.database
        .insertInto('workspaceImage')
        .values({ workspaceId, checksum, storageObjectId: objectId, touchedAt: new Date(0) })
        .execute()
    }
    const kept = await attachments.keep(people.cy, documentId, [
      { checksum: held, kind: 'image', mediaType: 'image/png' },
      { checksum: 'c'.repeat(43) + '=', kind: 'file', mediaType: 'text/plain', name: 'a.txt' }
    ])
    // Only what the workspace holds is kept; the other was never uploaded.
    expect(kept).toBe(1)
    expect(attachments.keep(people.ben, documentId, [])).rejects.toBeInstanceOf(
      DocumentNotFoundError
    )
    await releaseUnusedImages(runtime.database, new Date(), 10)
    const left = await runtime.database
      .selectFrom('workspaceImage')
      .select('checksum')
      .where('workspaceId', '=', workspaceId)
      .execute()
    expect(left.map((row) => row.checksum)).toEqual([held])
  })
})
