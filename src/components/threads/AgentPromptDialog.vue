<script setup lang="ts">
import { computed, ref, watch } from 'vue'

import { agentPromptFor } from '@/app/threads/live/agents'
import { liveRoom } from '@/app/threads/live/session'
import { roomWorkspace } from '@/app/threads/live/workspace-agents'
import { editAgent } from '@/app/threads/mock/agents'
import AppButton from '@/components/ui/button/AppButton.vue'
import AppDialogCancel from '@/components/ui/dialog/AppDialogCancel.vue'
import AppFormDialog from '@/components/ui/dialog/AppFormDialog.vue'
import AppTextarea from '@/components/ui/input/AppTextarea.vue'

import Avatar from './Avatar.vue'

/**
 * What this document adds to one of its workspace's agents' instructions (issue #5): the agent is
 * the workspace's, the same in every document of it; this is the document's own tuning, which
 * goes to the agent after its instructions, and everyone who edits the document shares.
 */
const text = ref('')

const agent = computed(() => {
  const name = agentPromptFor.value
  return name
    ? (liveRoom()
        ?.agents()
        .find((each) => each.name === name) ?? null)
    : null
})
const canEditWorkspace = computed(() => {
  const room = liveRoom()
  return room ? (roomWorkspace(room)?.canEdit ?? false) : false
})

const open = computed({
  get: () => agent.value !== null,
  set: (value) => {
    if (!value) agentPromptFor.value = null
  }
})

watch(agent, (now, before) => {
  if (now && now.id !== before?.id) text.value = liveRoom()?.agentPrompt(now.id) ?? ''
})

function save() {
  const room = liveRoom()
  if (room && agent.value) room.setAgentPrompt(agent.value.id, text.value)
  agentPromptFor.value = null
}

/** The agent itself is the workspace's, edited where every document of it gets the change. */
function editInWorkspace() {
  const name = agent.value?.name ?? null
  agentPromptFor.value = null
  editAgent(name)
}
</script>

<template>
  <AppFormDialog
    v-model:open="open"
    size="md"
    :heading="`${agent?.name ?? ''} · この文書での追加の指示`"
    description="ワークスペースのエージェントの指示のあとに、この文書でだけ足して渡します。この文書を編集できる人全員に共有されます"
    @submit="save"
  >
    <div v-if="agent" class="flex items-center gap-2" data-test-id="agent-prompt">
      <Avatar :name="agent.name" :color="agent.color" ai />
      <div class="min-w-0 flex-1">
        <div class="truncate text-xs font-semibold text-surface">{{ agent.name }}</div>
        <div class="truncate text-2xs text-muted">{{ agent.description }}</div>
      </div>
      <AppButton
        v-if="canEditWorkspace"
        size="sm"
        variant="ghost"
        data-test-id="agent-prompt-edit-workspace"
        @click="editInWorkspace"
      >
        <icon-lucide-building-2 class="size-3.5" aria-hidden="true" />
        ワークスペースのエージェントを編集
      </AppButton>
    </div>
    <details v-if="agent" class="rounded border border-border px-2 py-1.5 text-2xs text-muted">
      <summary class="cursor-pointer select-none">ワークスペースでの指示</summary>
      <p class="mt-1.5 whitespace-pre-wrap">{{ agent.instructions || '(なし)' }}</p>
    </details>
    <AppTextarea
      v-model="text"
      :rows="7"
      autofocus
      aria-label="この文書での追加の指示"
      placeholder="例: この文書はスマホのアプリ。余白は 8px 刻み、ボタンの高さは 44px 以上にする"
    />
    <template #footer>
      <AppDialogCancel />
      <AppButton type="submit" color="primary" variant="solid">保存</AppButton>
    </template>
  </AppFormDialog>
</template>
