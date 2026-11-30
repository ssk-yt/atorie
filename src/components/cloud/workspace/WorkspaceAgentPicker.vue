<script setup lang="ts">
import { computed } from 'vue'

import { agentChoices, chosenAgents, type AgentChoice } from '@/app/cloud/workspaces/first-agents'
import Avatar from '@/components/threads/Avatar.vue'
import AppCheckbox from '@/components/ui/toggle/AppCheckbox.vue'

/**
 * The new workspace's first agents (fork, issue #5): agents of the server's other workspaces and
 * the bundled ones, each tagged by where it comes from. A tag chooses its whole group. Two agents
 * of one name cannot both be chosen, since a name tells agents apart.
 */
const groups = computed(() => {
  const byTag = new Map<string, AgentChoice[]>()
  for (const choice of agentChoices.value) {
    const tag = choice.from ?? '同梱'
    byTag.set(tag, [...(byTag.get(tag) ?? []), choice])
  }
  return [...byTag].map(([tag, choices]) => ({ tag, choices }))
})

const chosen = computed(() => new Set(chosenAgents.value))
/** The names already chosen, by the key that chose them. */
const chosenNames = computed(
  () =>
    new Map(
      agentChoices.value
        .filter((choice) => chosen.value.has(choice.key))
        .map((choice) => [choice.agent.name, choice.key])
    )
)

function blocked(choice: AgentChoice): boolean {
  const by = chosenNames.value.get(choice.agent.name)
  return by !== undefined && by !== choice.key
}

function toggle(choice: AgentChoice, on: boolean) {
  if (on && blocked(choice)) return
  chosenAgents.value = on
    ? [...chosenAgents.value, choice.key]
    : chosenAgents.value.filter((key) => key !== choice.key)
}

function toggleGroup(choices: AgentChoice[]) {
  const all = choices.every((choice) => chosen.value.has(choice.key))
  for (const choice of choices) toggle(choice, !all)
}
</script>

<template>
  <section class="flex flex-col gap-2" data-test-id="workspace-agent-picker">
    <div class="text-xs font-medium text-surface">最初のエージェント</div>
    <p class="text-2xs text-muted">
      ほかのワークスペースのエージェントを写して始められます。写したあとは、このワークスペースのものです。選ばなければ、同梱の
      9 人から始めます。
    </p>
    <div class="flex max-h-56 flex-col gap-2 overflow-auto rounded border border-border p-2">
      <div v-for="group in groups" :key="group.tag" class="flex flex-col gap-1">
        <button
          type="button"
          class="self-start rounded-full bg-hover px-2 py-0.5 text-2xs text-surface hover:bg-accent/20"
          :data-tag="group.tag"
          @click="toggleGroup(group.choices)"
        >
          {{ group.tag }}
        </button>
        <label
          v-for="choice in group.choices"
          :key="choice.key"
          class="flex items-center gap-2 text-xs"
          :class="{ 'opacity-50': blocked(choice) }"
          :data-agent="choice.key"
        >
          <AppCheckbox
            :model-value="chosen.has(choice.key)"
            :disabled="blocked(choice)"
            :aria-label="`${choice.agent.name}(${group.tag})`"
            @update:model-value="(on) => toggle(choice, on)"
          />
          <Avatar :name="choice.agent.name" :color="choice.agent.color" ai size="sm" />
          <span class="font-medium">{{ choice.agent.name }}</span>
          <span class="min-w-0 flex-1 truncate text-2xs text-muted">{{
            choice.agent.description
          }}</span>
        </label>
      </div>
    </div>
  </section>
</template>
