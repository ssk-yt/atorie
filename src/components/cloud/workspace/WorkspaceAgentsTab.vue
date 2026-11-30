<script setup lang="ts">
import { onMounted, shallowRef } from 'vue'

import { openWorkspaceAgents } from '@/app/cloud/workspaces/agents-entry'
import { workspaceAgents, type SharedAgents } from '@/app/threads/live/workspace-agents'
import Avatar from '@/components/threads/Avatar.vue'
import AppButton from '@/components/ui/button/AppButton.vue'

/**
 * A workspace's agents in its settings (fork, issue #5): the agents every document of it shares,
 * and the way into editing them.
 */
const { serverId, workspaceId, workspaceName } = defineProps<{
  serverId: string
  workspaceId: string
  workspaceName: string
}>()
const emit = defineEmits<{ edit: [] }>()

const agents = shallowRef<SharedAgents | null>(null)
const failed = shallowRef(false)

onMounted(async () => {
  agents.value = await workspaceAgents({ serverId, workspaceId }).catch(() => null)
  failed.value = agents.value === null
})

function edit() {
  emit('edit')
  void openWorkspaceAgents(serverId, workspaceId, workspaceName)
}
</script>

<template>
  <section class="flex flex-col gap-3" data-test-id="workspace-agents-tab">
    <p class="text-xs text-muted">
      このワークスペースのすべての文書で使われるエージェントです。文書ごとの調整は、文書のスレッド欄のエージェントから「この文書での追加の指示」で行います。
    </p>
    <p v-if="failed" class="text-xs text-muted">
      このワークスペースのエージェントを読めませんでした。
    </p>
    <ul v-else-if="agents" class="flex flex-col gap-1.5">
      <li v-for="agent in agents.agents" :key="agent.id" class="flex items-center gap-2 text-xs">
        <Avatar :name="agent.name" :color="agent.color" ai />
        <span class="font-medium">{{ agent.name }}</span>
        <span class="min-w-0 flex-1 truncate text-2xs text-muted">{{ agent.description }}</span>
        <span v-if="agent.id === agents.defaultAgent" class="text-2xs text-muted">既定</span>
      </li>
    </ul>
    <div v-if="agents?.canEdit">
      <AppButton size="sm" variant="outline" data-test-id="workspace-agents-edit" @click="edit">
        <template #leading><icon-lucide-bot class="size-3.5" /></template>
        エージェントを編集
      </AppButton>
    </div>
  </section>
</template>
