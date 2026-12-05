<script setup lang="ts">
import { computed, ref, watch } from 'vue'

import type { AgentDef } from '@open-pencil/threads/protocol'

import { toast } from '@/app/shell/ui'
import { answerMissingAgents, missingAgentsOffer } from '@/app/threads/live/missing-agents'
import AppConfirmationDialog from '@/components/ui/dialog/AppConfirmationDialog.vue'
import AppCheckbox from '@/components/ui/toggle/AppCheckbox.vue'

import Avatar from './Avatar.vue'

/**
 * Asks whether to add to the workspace the agents this document's threads ran as that it lacks
 * (issue #5): a file put on Cloud, or a document from another workspace. All are chosen at first.
 */
const chosen = ref(new Set<string>())
const saving = ref(false)

const offer = computed(() => missingAgentsOffer.value)
const open = computed({
  get: () => offer.value !== null,
  set: (value) => {
    if (!value && !saving.value) void answer([])
  }
})

watch(offer, (now) => {
  chosen.value = new Set(now?.agents.map((agent) => agent.name))
})

function toggle(agent: AgentDef, on: boolean) {
  const next = new Set(chosen.value)
  if (on) next.add(agent.name)
  else next.delete(agent.name)
  chosen.value = next
}

async function answer(picked: AgentDef[]) {
  const current = offer.value
  if (!current) return
  saving.value = true
  try {
    await answerMissingAgents(current, picked)
  } catch (error) {
    toast.warning(`エージェントを追加できませんでした: ${String(error)}`)
  } finally {
    saving.value = false
    missingAgentsOffer.value = null
  }
}

function add() {
  void answer(offer.value?.agents.filter((agent) => chosen.value.has(agent.name)) ?? [])
}
</script>

<template>
  <AppConfirmationDialog
    v-model:open="open"
    heading="ワークスペースにないエージェント"
    description="この文書のスレッドは、このワークスペースにないエージェントで動いていました。追加すると、ワークスペースのすべての文書で使えます。追加しないエージェントのスレッドは、名前を残したまま動かせなくなります"
    cancel-label="追加しない"
    confirm-label="ワークスペースに追加"
    :confirm-disabled="chosen.size === 0"
    :confirm-loading="saving"
    @confirm="add"
  >
    <div class="flex flex-col gap-1.5" data-test-id="missing-agents">
      <label
        v-for="agent in offer?.agents ?? []"
        :key="agent.name"
        class="flex items-center gap-2 text-xs"
        :data-agent="agent.name"
      >
        <AppCheckbox
          :model-value="chosen.has(agent.name)"
          :ariaLabel="agent.name"
          @update:model-value="(on) => toggle(agent, on)"
        />
        <Avatar :name="agent.name" :color="agent.color" ai size="sm" />
        <span class="font-medium">{{ agent.name }}</span>
        <span class="min-w-0 flex-1 truncate text-2xs text-muted">{{ agent.description }}</span>
      </label>
    </div>
  </AppConfirmationDialog>
</template>
