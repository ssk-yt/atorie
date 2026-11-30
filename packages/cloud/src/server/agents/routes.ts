import {
  putWorkspaceAgentSchema,
  seedWorkspaceAgentsSchema,
  updateWorkspaceAgentsSchema,
  workspaceAgentIdSchema
} from '#cloud/contract'
import type { CloudActor } from '#cloud/server/auth'
import { DocumentNotFoundError } from '#cloud/server/documents/errors'
import {
  documentParams,
  validatedJSON,
  validatedParams,
  workspaceParams
} from '#cloud/server/validation'
import { Hono, type Context } from 'hono'
import * as v from 'valibot'

import {
  WorkspaceAgentMissingError,
  WorkspaceAgentNameTakenError,
  WorkspaceAgentsForbiddenError,
  WorkspaceAgentsNotFoundError,
  type WorkspaceAgentService
} from './service'

export type WorkspaceAgentRouteEnvironment = { Variables: { actor: CloudActor } }

const workspaceAgentParams = validatedParams(
  v.object({ workspaceId: v.pipe(v.string(), v.uuid()), agentId: workspaceAgentIdSchema })
)

function agentsError(context: Context, error: unknown): Response {
  if (error instanceof WorkspaceAgentsNotFoundError || error instanceof DocumentNotFoundError)
    return context.json({ error: { code: 'not_found' as const } }, 404)
  if (error instanceof WorkspaceAgentsForbiddenError)
    return context.json({ error: { code: 'forbidden' as const } }, 403)
  if (error instanceof WorkspaceAgentNameTakenError)
    return context.json({ error: { code: 'name_taken' as const } }, 409)
  if (error instanceof WorkspaceAgentMissingError)
    return context.json({ error: { code: 'invalid_request' as const } }, 400)
  throw error
}

/** A workspace's agents (fork, docs/03 §5.5): its members', and its documents' readers'. */
export function createWorkspaceAgentRoutes(agents: WorkspaceAgentService) {
  return new Hono<WorkspaceAgentRouteEnvironment>()
    .get('/workspaces/:workspaceId/agents', workspaceParams, async (context) => {
      try {
        const { workspaceId } = context.req.valid('param')
        return context.json({
          agents: await agents.forMember(context.get('actor').userId, workspaceId)
        })
      } catch (error) {
        return agentsError(context, error)
      }
    })
    .patch(
      '/workspaces/:workspaceId/agents',
      workspaceParams,
      validatedJSON(updateWorkspaceAgentsSchema),
      async (context) => {
        try {
          const { workspaceId } = context.req.valid('param')
          const { defaultAgent } = context.req.valid('json')
          return context.json({
            agents: await agents.setDefault(context.get('actor').userId, workspaceId, defaultAgent)
          })
        } catch (error) {
          return agentsError(context, error)
        }
      }
    )
    .post(
      '/workspaces/:workspaceId/agents/seed',
      workspaceParams,
      validatedJSON(seedWorkspaceAgentsSchema),
      async (context) => {
        try {
          const { workspaceId } = context.req.valid('param')
          return context.json({
            agents: await agents.seed(
              context.get('actor').userId,
              workspaceId,
              context.req.valid('json')
            )
          })
        } catch (error) {
          return agentsError(context, error)
        }
      }
    )
    .put(
      '/workspaces/:workspaceId/agents/:agentId',
      workspaceAgentParams,
      validatedJSON(putWorkspaceAgentSchema),
      async (context) => {
        try {
          const { workspaceId, agentId } = context.req.valid('param')
          const { agent } = context.req.valid('json')
          if (agent.id !== agentId)
            return context.json({ error: { code: 'invalid_request' as const } }, 400)
          return context.json({
            agents: await agents.put(context.get('actor').userId, workspaceId, agent)
          })
        } catch (error) {
          return agentsError(context, error)
        }
      }
    )
    .delete('/workspaces/:workspaceId/agents/:agentId', workspaceAgentParams, async (context) => {
      try {
        const { workspaceId, agentId } = context.req.valid('param')
        return context.json({
          agents: await agents.remove(context.get('actor').userId, workspaceId, agentId)
        })
      } catch (error) {
        return agentsError(context, error)
      }
    })
    .get('/documents/:documentId/agents', documentParams, async (context) => {
      try {
        const { documentId } = context.req.valid('param')
        return context.json({
          agents: await agents.forDocument(context.get('actor').userId, documentId)
        })
      } catch (error) {
        return agentsError(context, error)
      }
    })
}
