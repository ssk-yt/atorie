import {
  changesRoomSchema,
  collaborationTicketQuerySchema,
  resolveDocumentShareSchema,
  type ResolveDocumentShareInput
} from '#cloud/contract'
import type { CloudActor, CloudSessionResolver } from '#cloud/server/auth'
import type { CollaborationTicketService } from '#cloud/server/collaboration/service'
import type { CloudDatabase } from '#cloud/server/db'
import { DocumentNotFoundError } from '#cloud/server/documents'
import {
  CLOUD_RATE_LIMITS,
  routeParamResource,
  createResourceRateLimiter
} from '#cloud/server/rate-limit'
import { DocumentShareInvalidError, DocumentShareSignInRequiredError } from '#cloud/server/sharing'
import {
  documentParams,
  shareParams,
  validatedJSON,
  validatedQuery
} from '#cloud/server/validation'
import { Hono, type Context } from 'hono'
import type { Kysely } from 'kysely'

export type CollaborationRouteEnvironment = { Variables: { actor: CloudActor } }

function notFound(context: Context, error: unknown): Response | null {
  if (error instanceof DocumentNotFoundError || error instanceof DocumentShareInvalidError) {
    return context.json({ error: { code: 'not_found' as const } }, 404)
  }
  if (error instanceof DocumentShareSignInRequiredError) {
    return context.json({ error: { code: 'unauthorized' as const } }, 401)
  }
  return null
}

export function createCollaborationRoutes(
  service: CollaborationTicketService,
  rateLimit?: { database: Kysely<CloudDatabase>; secret: string }
) {
  const router = new Hono<CollaborationRouteEnvironment>()
  if (rateLimit) {
    for (const path of [
      '/documents/:documentId/collaboration-ticket',
      '/documents/:documentId/threads-ticket',
      '/documents/:documentId/changes-room'
    ]) {
      router.use(
        path,
        createResourceRateLimiter(
          rateLimit.database,
          rateLimit.secret,
          CLOUD_RATE_LIMITS.collaborationTicket,
          routeParamResource('documentId')
        )
      )
    }
  }
  return router
    .post(
      '/documents/:documentId/collaboration-ticket',
      documentParams,
      validatedQuery(collaborationTicketQuerySchema),
      async (context) => {
        try {
          return context.json({
            ticket: await service.issueUserTicket(
              context.get('actor'),
              context.req.valid('param').documentId,
              context.req.valid('query').formats === 'changes'
            )
          })
        } catch (error) {
          const response = notFound(context, error)
          if (response) return response
          throw error
        }
      }
    )
    .post(
      '/documents/:documentId/changes-room',
      documentParams,
      validatedJSON(changesRoomSchema),
      async (context) => {
        // The document is too large for a room of all its layers (fork, docs/07 §9.1).
        try {
          await service.startChangesRoom(
            context.get('actor'),
            context.req.valid('param').documentId,
            context.req.valid('json').roomId
          )
          return context.body(null, 204)
        } catch (error) {
          const response = notFound(context, error)
          if (response) return response
          throw error
        }
      }
    )
    .post('/documents/:documentId/threads-ticket', documentParams, async (context) => {
      // The document's threads room (fork, docs/06 §2.0); a 404 for whoever may not read them.
      try {
        return context.json({
          ticket: await service.issueThreadsTicket(
            context.get('actor'),
            context.req.valid('param').documentId
          )
        })
      } catch (error) {
        const response = notFound(context, error)
        if (response) return response
        throw error
      }
    })
}

export function createPublicCollaborationRoutes(
  service: Pick<CollaborationTicketService, 'issueShareTicket'>,
  resolveSession?: CloudSessionResolver
) {
  // The document's room, or its threads room (fork, docs/06 §2.0), for whoever opened its link.
  async function issue(
    context: Context<CollaborationRouteEnvironment>,
    shareId: string,
    input: ResolveDocumentShareInput,
    channel: 'design' | 'threads'
  ) {
    try {
      const actor = resolveSession ? await resolveSession(context.req.raw) : null
      // A signed-in caller is named in error reports, as on the routes that require one.
      if (actor) context.set('actor', actor)
      return context.json({
        ticket: await service.issueShareTicket(shareId, input, actor ?? undefined, channel)
      })
    } catch (error) {
      const response = notFound(context, error)
      if (response) return response
      throw error
    }
  }
  return new Hono<CollaborationRouteEnvironment>()
    .post(
      '/shares/:shareId/collaboration-ticket',
      shareParams,
      validatedJSON(resolveDocumentShareSchema),
      (context) =>
        issue(context, context.req.valid('param').shareId, context.req.valid('json'), 'design')
    )
    .post(
      '/shares/:shareId/threads-ticket',
      shareParams,
      validatedJSON(resolveDocumentShareSchema),
      (context) =>
        issue(context, context.req.valid('param').shareId, context.req.valid('json'), 'threads')
    )
}
