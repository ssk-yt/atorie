<script setup lang="ts">
import { computed, onMounted, watch } from 'vue'

import { useAutomationMessages, useSettingsMessages } from '@open-pencil/vue/i18n'

import { openToolAccessSettings, toolAccessCounts } from '@/app/automation/tool-access/settings/use'
import { useAgentAccess } from '@/app/threads/companion/agent-access'
import { companionRuntime } from '@/app/threads/companion/runtime'
import SettingsGroup from '@/components/settings/layout/SettingsGroup.vue'
import SettingsRow from '@/components/settings/layout/SettingsRow.vue'
import SettingsSection from '@/components/settings/layout/SettingsSection.vue'
import AppButton from '@/components/ui/button/AppButton.vue'
import AppCopyField from '@/components/ui/input/AppCopyField.vue'
import AppSwitch from '@/components/ui/toggle/AppSwitch.vue'

/**
 * The switch that lets the person's own Claude Code run Atorie headless (fork, docs/03 §2.4): it
 * then reads and edits Cloud documents with no Atorie open. On is `atorie mcp` added to it.
 */
const { state, busy, problem, available, connected, lacking, connect, check, add, remove } =
  useAgentAccess()

const automation = useAutomationMessages()
const settings = useSettingsMessages()

/** What to ask once it is added, for example; the tools tell Claude Code the rest themselves. */
const EXAMPLE = 'Atorie の「<文書名>」のデザインどおりに実装してください。'

const LABEL = 'ヘッドレスで動かす'
const enabled = computed({
  get: () => state.value === 'added',
  set: (on) => void (on ? add() : remove())
})

onMounted(() => void connect())
watch(
  available,
  (now) => {
    if (now) void check()
  },
  { immediate: true }
)
</script>

<template>
  <SettingsSection>
    <template #title>ヘッドレス</template>
    <template #description
      >Atorie を閉じたまま使えます。Claude Code などのエージェントが、Cloud
      の文書を読み書きします。</template
    >
    <SettingsGroup data-test-id="settings-claude-code-access">
      <SettingsRow :label="LABEL">
        <template #description>
          <span class="mt-1 block text-2xs leading-relaxed text-muted">
            <template v-if="lacking"
              >動いている Companion が古いか、必要なプログラムを用意できませんでした。別に起動した
              atorie-companion があれば終了して、Atorie を開き直してください。</template
            >
            <template
              v-else-if="!available && (connected || companionRuntime.status === 'connecting')"
              >準備しています…</template
            >
            <template v-else-if="!available"
              >デスクトップ版の Atorie か Companion につながると、オンにできます。<template
                v-if="companionRuntime.reason"
                >({{ companionRuntime.reason }})</template
              ></template
            >
            <template v-else-if="state === 'other'"
              >Claude Code に「atorie」という名前の別の MCP
              が登録されています。それを外すとオンにできます。</template
            >
            <template v-else
              >Claude Code に登録します。ローカルサーバーがオフでも使えます。</template
            >
            <template v-if="companionRuntime.place === 'remote' && companionRuntime.hello?.machine">
              ({{ companionRuntime.hello.machine }} の Claude Code)</template
            >
          </span>
          <span v-if="problem" role="alert" class="mt-1 block text-2xs text-warning">{{
            problem
          }}</span>
        </template>
        <AppSwitch
          v-model="enabled"
          :label="LABEL"
          :disabled="!available || busy || state === null || state === 'other'"
          data-test-id="settings-headless"
        />
      </SettingsRow>
      <!-- The same choices as the local server's, which may be off. -->
      <SettingsRow
        v-if="state === 'added'"
        :label="settings.toolAccess"
        :description="automation.toolsEnabled(toolAccessCounts.mcp)"
      >
        <AppButton size="xs" variant="outline" @click="openToolAccessSettings('mcp')">{{
          settings.edit
        }}</AppButton>
      </SettingsRow>
      <div v-if="state === 'added'" class="flex flex-col gap-1.5 px-3 py-2.5">
        <span class="text-2xs text-muted">プロンプト例</span>
        <AppCopyField :value="EXAMPLE" copy-label="コピー" copied-label="コピーしました" />
      </div>
    </SettingsGroup>
  </SettingsSection>
</template>
