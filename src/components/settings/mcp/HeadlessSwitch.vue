<script setup lang="ts">
import { computed, watch } from 'vue'

import { CLI_LABELS, type CLIName, type CLIPlace } from '@open-pencil/threads/protocol'
import { vTestId } from '@open-pencil/vue/testing'

import { useAgentAccess } from '@/app/threads/companion/agent-access'
import SettingsRow from '@/components/settings/layout/SettingsRow.vue'
import AppSwitch from '@/components/ui/toggle/AppSwitch.vue'

/** Gives headless Atorie to one of the person's coding agents, or takes it away. */
const {
  cli,
  place = 'here',
  available
} = defineProps<{ cli: CLIName; place?: CLIPlace; available: boolean }>()
const label = computed(() => CLI_LABELS[cli] + (place === 'wsl' ? '(WSL)' : ''))
const testId = computed(() => `settings-headless-${cli}${place === 'wsl' ? '-wsl' : ''}`)
/** Whether it has it, for what the settings show once any of them does. */
const added = defineModel<boolean>('added', { default: false })

const { state, busy, problem, check, add, remove } = useAgentAccess(cli, place)
const enabled = computed({
  get: () => state.value === 'added',
  set: (on) => void (on ? add() : remove())
})
watch(enabled, (on) => (added.value = on))
watch(
  () => available,
  (now) => {
    if (now) void check()
  },
  { immediate: true }
)
</script>

<template>
  <SettingsRow :label="label">
    <template v-if="state === 'other' || problem" #description>
      <span v-if="state === 'other'" class="mt-1 block text-2xs leading-relaxed text-muted"
        >「atorie」という名前の別の MCP が登録されています。それを外すとオンにできます。</span
      >
      <span v-if="problem" role="alert" class="mt-1 block text-2xs text-warning">{{
        problem
      }}</span>
    </template>
    <AppSwitch
      v-model="enabled"
      v-test-id="testId"
      :label="label"
      :disabled="!available || busy || state === null || state === 'other'"
    />
  </SettingsRow>
</template>
