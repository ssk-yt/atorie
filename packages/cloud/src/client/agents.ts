import {
  workspaceAgentsResponseSchema,
  type WorkspaceAgent,
  type WorkspaceAgents
} from '#cloud/contract'
import type { CloudAPI } from '#cloud/server/api'
import type { hc } from 'hono/client'

import { parseResponse, type CloudClientDiagnostic } from './response'

/** A workspace's agents (fork, docs/03 §5.5): read by its members and its documents' readers. */
export function createWorkspaceAgentRequests(
  client: ReturnType<typeof hc<CloudAPI>>,
  onDiagnostic?: CloudClientDiagnostic
) {
  return {
    async listWorkspaceAgents(workspaceId: string): Promise<WorkspaceAgents> {
      return (
        await parseResponse(
          client.workspaces[':workspaceId'].agents.$get({ param: { workspaceId } }),
          workspaceAgentsResponseSchema,
          onDiagnostic
        )
      ).agents
    },
    /** The agents of the document's workspace; a 404 from a Cloud without workspace agents. */
    async listDocumentAgents(documentId: string): Promise<WorkspaceAgents> {
      return (
        await parseResponse(
          client.documents[':documentId'].agents.$get({ param: { documentId } }),
          workspaceAgentsResponseSchema,
          onDiagnostic
        )
      ).agents
    },
    async putWorkspaceAgent(workspaceId: string, agent: WorkspaceAgent): Promise<WorkspaceAgents> {
      return (
        await parseResponse(
          client.workspaces[':workspaceId'].agents[':agentId'].$put({
            param: { workspaceId, agentId: agent.id },
            json: { agent }
          }),
          workspaceAgentsResponseSchema,
          onDiagnostic
        )
      ).agents
    },
    async deleteWorkspaceAgent(workspaceId: string, agentId: string): Promise<WorkspaceAgents> {
      return (
        await parseResponse(
          client.workspaces[':workspaceId'].agents[':agentId'].$delete({
            param: { workspaceId, agentId }
          }),
          workspaceAgentsResponseSchema,
          onDiagnostic
        )
      ).agents
    },
    /** Gives the workspace its first agents, once; a workspace already given them keeps its own. */
    async seedWorkspaceAgents(
      workspaceId: string,
      agents: WorkspaceAgent[],
      defaultAgent: string | null
    ): Promise<WorkspaceAgents> {
      return (
        await parseResponse(
          client.workspaces[':workspaceId'].agents.seed.$post({
            param: { workspaceId },
            json: { agents, defaultAgent }
          }),
          workspaceAgentsResponseSchema,
          onDiagnostic
        )
      ).agents
    },
    async setWorkspaceDefaultAgent(
      workspaceId: string,
      defaultAgent: string | null
    ): Promise<WorkspaceAgents> {
      return (
        await parseResponse(
          client.workspaces[':workspaceId'].agents.$patch({
            param: { workspaceId },
            json: { defaultAgent }
          }),
          workspaceAgentsResponseSchema,
          onDiagnostic
        )
      ).agents
    }
  }
}
