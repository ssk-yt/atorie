<script setup lang="ts">
import { onMounted, watch } from 'vue'

import { useAgentAccess } from '@/app/threads/companion/agent-access'
import { companionRuntime } from '@/app/threads/companion/runtime'
import SettingsGroup from '@/components/settings/layout/SettingsGroup.vue'
import SettingsRow from '@/components/settings/layout/SettingsRow.vue'
import AppButton from '@/components/ui/button/AppButton.vue'
import AppStatus from '@/components/ui/feedback/AppStatus.vue'
import AppCopyField from '@/components/ui/input/AppCopyField.vue'

/**
 * The row that gives the person's own Claude Code headless Atorie with one press (fork, docs/03
 * §2.4): it then reads and edits Cloud documents with no Atorie open.
 */
const { state, busy, problem, available, connected, lacking, connect, check, add, remove } =
  useAgentAccess()

/** What to ask once it is added, for example; the tools tell Claude Code the rest themselves. */
const EXAMPLE = 'デザインは Atorie の <文書のリンク> です。この通りに実装してください。'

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
  <SettingsGroup data-test-id="settings-claude-code-access">
    <SettingsRow label="Claude Code">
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
            >デスクトップ版の Atorie か Companion につながると、ここから追加できます。<template
              v-if="companionRuntime.reason"
              >({{ companionRuntime.reason }})</template
            ></template
          >
          <template v-else-if="state === 'other'"
            >Claude Code に「atorie」という名前の別の MCP
            が登録されています。それを外すと追加できます。</template
          >
          <template v-else-if="state === 'added'"
            >Atorie を閉じていても、Cloud の文書を読んだり編集したりできます。開いている Claude Code
            は、開き直すと使えます。</template
          >
          <template v-else
            >追加すると、Atorie を閉じていても、Claude Code が Cloud
            の文書を読んだり編集したりできます。</template
          >
          <template v-if="companionRuntime.place === 'remote' && companionRuntime.hello?.machine">
            ({{ companionRuntime.hello.machine }} の Claude Code)</template
          >
        </span>
        <span v-if="problem" role="alert" class="mt-1 block text-2xs text-warning">{{
          problem
        }}</span>
      </template>
      <div v-if="available" class="flex items-center gap-2">
        <template v-if="state === 'added'">
          <AppStatus tone="success">追加済み</AppStatus>
          <AppButton size="xs" variant="outline" :loading="busy" @click="remove">外す</AppButton>
        </template>
        <AppButton
          v-else-if="state !== 'other'"
          size="xs"
          variant="outline"
          :loading="busy"
          data-test-id="settings-claude-code-add"
          @click="add"
          >追加</AppButton
        >
      </div>
    </SettingsRow>
    <div v-if="state === 'added'" class="flex flex-col gap-1.5 px-3 py-2.5">
      <span class="text-2xs text-muted">頼み方の例</span>
      <AppCopyField :value="EXAMPLE" copy-label="コピー" copied-label="コピーしました" />
    </div>
  </SettingsGroup>
</template>
