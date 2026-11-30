import { CloudAPIError } from '@open-pencil/cloud/client'
import type { WorkspaceAgent, WorkspaceAgents } from '@open-pencil/cloud/contract'
import type { AgentDef } from '@open-pencil/threads/protocol'

import type { StorageDocumentBinding } from '@/app/integrations/storage/types'
import type {
  WorkspaceAgentsCloud,
  WorkspaceAgentsState,
  WorkspaceRef
} from '@/app/threads/live/access'

import { isCloudBinding } from '../documents/status'
import { findCloudServer } from '../servers/store'
import { cloudAPIClient, cloudConnection } from '../sessions/connection'

/*
 * A workspace's agents in Cloud (fork, issue #5), as threads ask for them: the definitions its
 * documents share, read and changed through the workspace's server. A server that keeps none, as
 * an upstream one, answers a 404 without `not_found`, and its documents keep their own agents.
 */

function clientOf(serverId: string) {
  const server = findCloudServer(serverId)
  const discovery = server ? cloudConnection(server.id).discovery : null
  return server && discovery ? cloudAPIClient(server, discovery) : null
}

function requireClient(serverId: string) {
  const client = clientOf(serverId)
  if (!client) throw new Error('The workspace’s server is not signed in')
  return client
}

const stateOf = (ref: WorkspaceRef, agents: WorkspaceAgents): WorkspaceAgentsState => ({
  ref,
  ...agents
})

/** A definition as Cloud keeps it: the app's own, whole. */
const asWorkspaceAgent = (agent: AgentDef): WorkspaceAgent => ({ ...agent })

/** No workspace agents for this person here: none kept by the server, or none they may read. */
function isMissing(error: unknown): boolean {
  return error instanceof CloudAPIError && (error.status === 404 || error.status === 403)
}

function refOf(binding: StorageDocumentBinding): WorkspaceRef | null {
  return binding.profileId && binding.containerId
    ? { serverId: binding.profileId, workspaceId: binding.containerId }
    : null
}

export const cloudWorkspaceAgents: WorkspaceAgentsCloud = {
  async forDocument(store) {
    const binding = store.getStorageBinding()
    if (!binding || !isCloudBinding(binding)) return null
    const ref = refOf(binding)
    const client = ref ? clientOf(ref.serverId) : null
    if (!ref || !client) return null
    try {
      return stateOf(ref, await client.listDocumentAgents(binding.documentId))
    } catch (error) {
      if (isMissing(error)) return null
      throw error
    }
  },
  async forWorkspace(ref) {
    const client = clientOf(ref.serverId)
    if (!client) return null
    try {
      return stateOf(ref, await client.listWorkspaceAgents(ref.workspaceId))
    } catch (error) {
      if (isMissing(error)) return null
      throw error
    }
  },
  async seed(ref, agents, defaultAgent) {
    const client = requireClient(ref.serverId)
    return stateOf(
      ref,
      await client.seedWorkspaceAgents(ref.workspaceId, agents.map(asWorkspaceAgent), defaultAgent)
    )
  },
  async put(ref, agent) {
    return stateOf(
      ref,
      await requireClient(ref.serverId).putWorkspaceAgent(ref.workspaceId, asWorkspaceAgent(agent))
    )
  },
  async remove(ref, agentId) {
    return stateOf(
      ref,
      await requireClient(ref.serverId).deleteWorkspaceAgent(ref.workspaceId, agentId)
    )
  },
  async setDefault(ref, agentId) {
    return stateOf(
      ref,
      await requireClient(ref.serverId).setWorkspaceDefaultAgent(ref.workspaceId, agentId)
    )
  }
}
