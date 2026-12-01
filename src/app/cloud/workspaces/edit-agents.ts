import { toast } from '@/app/shell/ui'
import { editWorkspaceAgents } from '@/app/threads/live/agents'
import { agentDefs, editAgent } from '@/app/threads/mock/agents'

/*
 * A workspace's agents are edited from its header on Home, the "エージェント" button (fork,
 * issue #5, docs/05 §11): the Agents dialog, on the workspace's agents rather than a document's.
 */

/** Opens the Agents dialog on a workspace's agents. */
export async function openWorkspaceAgents(
  serverId: string,
  workspaceId: string,
  name: string
): Promise<void> {
  const opened = await editWorkspaceAgents({ serverId, workspaceId }, name).catch(
    (error: unknown) => {
      console.warn('[cloud] could not read the workspace’s agents:', error)
      return false
    }
  )
  if (!opened) {
    toast.error('このワークスペースのエージェントを読めませんでした')
    return
  }
  editAgent(agentDefs.at(0)?.name ?? null)
}
