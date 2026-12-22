<script setup lang="ts">
import { computed, onMounted, reactive } from 'vue'

import type { CLIName } from '@open-pencil/threads/protocol'
import { useAutomationMessages, useSettingsMessages } from '@open-pencil/vue/i18n'

import { openToolAccessSettings, toolAccessCounts } from '@/app/automation/tool-access/settings/use'
import { agentsToGive, useAgentProgram } from '@/app/threads/companion/agent-access'
import { companionRuntime } from '@/app/threads/companion/runtime'
import SettingsGroup from '@/components/settings/layout/SettingsGroup.vue'
import SettingsRow from '@/components/settings/layout/SettingsRow.vue'
import SettingsSection from '@/components/settings/layout/SettingsSection.vue'
import AppButton from '@/components/ui/button/AppButton.vue'
import AppCopyField from '@/components/ui/input/AppCopyField.vue'

import HeadlessSwitch from './HeadlessSwitch.vue'

/**
 * The switches that let the person's own coding agents run Atorie headless (fork, docs/03 §2.4):
 * they then read and edit Cloud documents with no Atorie open. On is `atorie mcp` added to one.
 */
const { available, connected, lacking, connect } = useAgentProgram()

const automation = useAutomationMessages()
const settings = useSettingsMessages()

/** What to ask once it is added, for example; the tools tell the agent the rest themselves. */
const EXAMPLE = 'Atorie の「<文書名>」のデザインどおりに実装してください。'

const agents = computed(agentsToGive)
const added = reactive<Partial<Record<CLIName, boolean>>>({})
const anyAdded = computed(() => agents.value.some((cli) => added[cli]))
/** Why nothing can be switched now, or null. */
const waiting = computed(() => {
  if (lacking.value)
    return '動いている Companion が古いか、必要なプログラムを用意できませんでした。別に起動した atorie-companion があれば終了して、Atorie を開き直してください。'
  if (available.value) return null
  if (connected.value || companionRuntime.status === 'connecting') return '準備しています…'
  const why = companionRuntime.reason
  return `デスクトップ版の Atorie でオンにできます。${why ? `(${why})` : ''}`
})
/** Where the agents are, when that is not this machine. */
const elsewhere = computed(() =>
  companionRuntime.place === 'remote' ? companionRuntime.hello?.machine : undefined
)

onMounted(() => void connect())
</script>

<template>
  <SettingsSection>
    <template #title>ヘッドレス</template>
    <template #description
      >Atorie を閉じたまま使えます。オンにしたエージェントが、Cloud
      の文書を読み書きします。ローカルサーバーがオフでも使えます。<template v-if="elsewhere"
        >({{ elsewhere }} のエージェント)</template
      ></template
    >
    <SettingsGroup data-test-id="settings-headless">
      <p v-if="waiting" class="px-3 py-2.5 text-2xs leading-relaxed text-muted">{{ waiting }}</p>
      <HeadlessSwitch
        v-for="cli in agents"
        :key="cli"
        v-model:added="added[cli]"
        :cli="cli"
        :available="available"
      />
      <!-- The same choices as the local server's, which may be off. -->
      <SettingsRow
        v-if="anyAdded"
        :label="settings.toolAccess"
        :description="automation.toolsEnabled(toolAccessCounts.mcp)"
      >
        <AppButton size="xs" variant="outline" @click="openToolAccessSettings('mcp')">{{
          settings.edit
        }}</AppButton>
      </SettingsRow>
      <div v-if="anyAdded" class="flex flex-col gap-1.5 px-3 py-2.5">
        <span class="text-2xs text-muted">プロンプト例</span>
        <AppCopyField :value="EXAMPLE" copy-label="コピー" copied-label="コピーしました" />
      </div>
    </SettingsGroup>
  </SettingsSection>
</template>
