import {
  postThreadNoticesSchema,
  readInboxSchema,
  threadAttachmentsSchema,
  updateThreadVisibilitySchema
} from '#cloud/contract'
import type { CloudActor } from '#cloud/server/auth'
import { DocumentNotFoundError } from '#cloud/server/documents/errors'
import { documentParams, validatedJSON, validatedQuery } from '#cloud/server/validation'
import { Hono, type Context } from 'hono'
import * as v from 'valibot'

import { ThreadVisibilityForbiddenError, type ThreadAccessService } from './access'
import type { ThreadAttachmentService } from './attachments'
import { ThreadNoticeBudgetError, type ThreadInboxService } from './inbox'

export type ThreadRouteEnvironment = { Variables: { actor: CloudActor } }

const inboxQuerySchema = v.object({ since: v.optional(v.pipe(v.string(), v.isoTimestamp())) })

function threadsError(context: Context, error: unknown): Response {
  if (error instanceof DocumentNotFoundError)
    return context.json({ error: { code: 'not_found' as const } }, 404)
  if (error instanceof ThreadVisibilityForbiddenError)
    return context.json({ error: { code: 'forbidden' as const } }, 403)
  if (error instanceof ThreadNoticeBudgetError)
    return context.json({ error: { code: 'rate_limited' as const } }, 429)
  throw error
}

/**
 * What Cloud keeps of documents' agent threads beside their rooms (fork, docs/03 §5.3, §5.4): who
 * may read them, people's inboxes, and the images and files the threads hold.
 */
export function createThreadRoutes(services: {
  access: ThreadAccessService
  inbox: ThreadInboxService
  attachments: ThreadAttachmentService
}) {
  return new Hono<ThreadRouteEnvironment>()
    .get('/documents/:documentId/thread-access', documentParams, async (context) => {
      try {
        const { documentId } = context.req.valid('param')
        return context.json({
          threads: await services.access.access(context.get('actor').userId, documentId)
        })
      } catch (error) {
        return threadsError(context, error)
      }
    })
    .patch(
      '/documents/:documentId/thread-access',
      documentParams,
      validatedJSON(updateThreadVisibilitySchema),
      async (context) => {
        try {
          const { documentId } = context.req.valid('param')
          const { visibility } = context.req.valid('json')
          return context.json({
            threads: await services.access.setVisibility(
              context.get('actor').userId,
              documentId,
              visibility
            )
          })
        } catch (error) {
          return threadsError(context, error)
        }
      }
    )
    .post(
      '/documents/:documentId/inbox',
      documentParams,
      validatedJSON(postThreadNoticesSchema),
      async (context) => {
        try {
          const { documentId } = context.req.valid('param')
          const { items } = context.req.valid('json')
          return context.json(
            await services.inbox.post(context.get('actor').userId, documentId, items)
          )
        } catch (error) {
          return threadsError(context, error)
        }
      }
    )
    .post(
      '/documents/:documentId/thread-attachments',
      documentParams,
      validatedJSON(threadAttachmentsSchema),
      async (context) => {
        try {
          const { documentId } = context.req.valid('param')
          const { attachments } = context.req.valid('json')
          return context.json({
            kept: await services.attachments.keep(
              context.get('actor').userId,
              documentId,
              attachments
            )
          })
        } catch (error) {
          return threadsError(context, error)
        }
      }
    )
    .get('/inbox', validatedQuery(inboxQuerySchema), async (context) => {
      const { since } = context.req.valid('query')
      return context.json(
        await services.inbox.list(context.get('actor').userId, {
          since: since ? new Date(since) : undefined
        })
      )
    })
    .post('/inbox/read', validatedJSON(readInboxSchema), async (context) => {
      await services.inbox.read(context.get('actor').userId, context.req.valid('json'))
      return context.json({ ok: true })
    })
}
