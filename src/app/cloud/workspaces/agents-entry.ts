import { isClient, useLocalStorage } from '@vueuse/core'
import { computed } from 'vue'

import { toast } from '@/app/shell/ui'
import { editWorkspaceAgents } from '@/app/threads/live/agents'
import { agentDefs, editAgent } from '@/app/threads/mock/agents'

/*
 * Where a workspace's agents are edited from (fork, issue #5, being decided): `a` a button in the
 * workspace's header on Home, `b` a tab of the workspace's settings. `?agents-entry=a|b` picks one,
 * and the browser keeps it.
 */

export type AgentsEntry = 'a' | 'b'

const stored = useLocalStorage<AgentsEntry>('atorie:agents-entry', 'a')

function isEntry(value: string | null): value is AgentsEntry {
  return value === 'a' || value === 'b'
}

if (isClient) {
  const asked = new URLSearchParams(location.search).get('agents-entry')
  if (isEntry(asked)) stored.value = asked
}

/** Where this browser edits a workspace's agents from. */
export const agentsEntry = computed<AgentsEntry>(() => (isEntry(stored.value) ? stored.value : 'a'))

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
