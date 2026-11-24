import * as v from 'valibot'

/*
 * What Cloud keeps of a document's agent threads beside their room (fork, docs/03 §5.3, §5.4,
 * docs/06 §1): who may read them, the inbox notices people leave each other about them, and the
 * images and files they hold.
 */

/** Who may read a document's threads: people who may edit it, or everyone who may view it. */
export const threadVisibilitySchema = v.picklist(['editors', 'viewers'])
export type ThreadVisibility = v.InferOutput<typeof threadVisibilitySchema>

/** Whether this person may read the document's threads, and change who may. */
export const threadAccessSchema = v.object({
  visible: v.boolean(),
  visibility: threadVisibilitySchema,
  canChange: v.boolean()
})
export type ThreadAccess = v.InferOutput<typeof threadAccessSchema>
export const threadAccessResponseSchema = v.object({ threads: threadAccessSchema })

export const updateThreadVisibilitySchema = v.object({ visibility: threadVisibilitySchema })

/** The most notices one account may leave in a day; past it, the rest are refused. */
export const THREAD_NOTICES_PER_DAY = 1_000
/** The longest excerpt a notice carries. */
export const THREAD_NOTICE_EXCERPT_MAX = 200

export const threadNoticeKindSchema = v.picklist([
  'mention',
  'question',
  'complete',
  'continued',
  'takeover'
])
export type ThreadNoticeKind = v.InferOutput<typeof threadNoticeKindSchema>

const threadIdSchema = v.pipe(v.string(), v.regex(/^t_[0-9a-f]{16}$/))
const shortText = (max: number) => v.pipe(v.string(), v.maxLength(max))

/** A notice someone's app leaves for one person (`POST /documents/:id/inbox`). */
export const threadNoticePostSchema = v.object({
  /** Chosen by the sender, so one sent again lands once. */
  id: v.pipe(v.string(), v.uuid()),
  kind: threadNoticeKindSchema,
  to: v.pipe(v.string(), v.minLength(1), v.maxLength(128)),
  threadId: threadIdSchema,
  lineUuid: v.optional(shortText(128)),
  agent: v.optional(shortText(64)),
  runner: v.optional(shortText(128)),
  excerpt: shortText(THREAD_NOTICE_EXCERPT_MAX)
})
export type ThreadNoticePost = v.InferOutput<typeof threadNoticePostSchema>
export const postThreadNoticesSchema = v.object({
  items: v.pipe(v.array(threadNoticePostSchema), v.minLength(1), v.maxLength(50))
})

const inboxBase = {
  id: v.string(),
  documentId: v.string(),
  documentName: v.string(),
  sender: v.object({ id: v.string(), name: v.string(), image: v.nullable(v.string()) }),
  excerpt: v.string(),
  createdAt: v.string(),
  read: v.boolean()
}

/**
 * One thing in a person's inbox (`GET /inbox`): a thread notice, or a comment that names them or
 * answers a comment thread they wrote in, which Cloud's comments already know.
 */
export const inboxItemSchema = v.variant('source', [
  v.object({
    source: v.literal('thread'),
    ...inboxBase,
    kind: threadNoticeKindSchema,
    threadId: v.string(),
    lineUuid: v.nullable(v.string()),
    agent: v.nullable(v.string()),
    runner: v.nullable(v.string())
  }),
  v.object({
    source: v.literal('comment'),
    ...inboxBase,
    kind: v.picklist(['mention', 'reply']),
    commentThreadId: v.string(),
    commentId: v.string()
  })
])
export type InboxItem = v.InferOutput<typeof inboxItemSchema>
export const inboxResponseSchema = v.object({
  items: v.array(inboxItemSchema),
  /** Unread items, counted up to 99. */
  unread: v.number()
})

/** Marks inbox items read: thread notices and comment threads by ID, or everything. */
export const readInboxSchema = v.union([
  // First: the other shape takes any object, and would drop `all`.
  v.object({ all: v.literal(true) }),
  v.object({
    notices: v.optional(v.pipe(v.array(v.pipe(v.string(), v.uuid())), v.maxLength(200)), []),
    commentThreads: v.optional(v.pipe(v.array(v.pipe(v.string(), v.uuid())), v.maxLength(200)), [])
  })
])

/** What a thread attachment is (docs/06 §1.3, §1.4). */
export const threadAttachmentKindSchema = v.picklist([
  'image',
  'file',
  'tool-result',
  'run-changes'
])

/**
 * Bytes a document's threads hold, already uploaded as workspace images, to keep although no saved
 * revision uses them (`POST /documents/:id/thread-attachments`).
 */
export const threadAttachmentsSchema = v.object({
  attachments: v.pipe(
    v.array(
      v.object({
        // SHA-256, base64, as the server names stored objects (`documents.ts`).
        checksum: v.pipe(v.string(), v.regex(/^[A-Za-z0-9+/]{43}=$/)),
        kind: threadAttachmentKindSchema,
        mediaType: shortText(128),
        name: v.optional(shortText(256))
      })
    ),
    v.minLength(1),
    v.maxLength(100)
  )
})
