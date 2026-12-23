<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'

import type { CLIName, CLIPlace, CLIsWhere } from '@open-pencil/threads/protocol'
import { useAutomationMessages, useSettingsMessages } from '@open-pencil/vue/i18n'

import { openToolAccessSettings, toolAccessCounts } from '@/app/automation/tool-access/settings/use'
import { agentsToGive, agentsWithWSL, useAgentProgram } from '@/app/threads/companion/agent-access'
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

/** What Windows and its WSL have, once WSL has started; until then, what threads run on here. */
const where = ref<CLIsWhere | null>(null)
type Agent = { key: string; cli: CLIName; place: CLIPlace }
const agents = computed<Agent[]>(() => {
  const inWSL = (cli: CLIName) => companionRuntime.hello?.clis[cli]?.place === 'wsl'
  const here = where.value?.here ?? agentsToGive().filter((cli) => !inWSL(cli))
  return [
    ...here.map((cli) => ({ key: cli, cli, place: 'here' as const })),
    ...(where.value?.wsl ?? []).map((cli) => ({ key: `${cli}-wsl`, cli, place: 'wsl' as const }))
  ]
})
const added = reactive<Record<string, boolean>>({})
const anyAdded = computed(() => agents.value.some(({ key }) => added[key]))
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
watch(
  available,
  async (now) => {
    if (!now) return
    try {
      where.value = await agentsWithWSL()
    } catch (error) {
      console.warn('[threads] could not look inside WSL:', error)
    }
  },
  { immediate: true }
)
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
        v-for="{ key, cli, place } in agents"
        :key="key"
        v-model:added="added[key]"
        :cli="cli"
        :place="place"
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
