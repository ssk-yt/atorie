<script setup lang="ts">
import { computed, onMounted } from 'vue'

import { companionRuntime, recheckCompanion } from '@/app/threads/companion/runtime'
import SettingsSection from '@/components/settings/layout/SettingsSection.vue'
import AppCopyField from '@/components/ui/input/AppCopyField.vue'

/**
 * How a person's own Claude Code gets headless Atorie (`atorie mcp`, fork, docs/03): the command
 * that registers the program the Companion keeps in place. Run once in a project's folder.
 */
const program = computed(() => companionRuntime.hello?.agentCommand)
const machine = computed(() => companionRuntime.hello?.machine)

/** What to ask once it is registered; the tools tell the agent the rest themselves. */
const REQUEST = 'デザインは Atorie の <文書のリンク> です。この通りに実装してください。'

// The program is put in place while the Companion starts, maybe after it first said hello.
onMounted(() => {
  if (companionRuntime.status !== 'connected' || program.value) return
  recheckCompanion().catch((error: unknown) =>
    console.warn('[threads] could not ask the Companion again:', error)
  )
})
</script>

<template>
  <SettingsSection data-test-id="settings-headless-atorie">
    <template #title>Claude Code から Atorie Cloud を使う</template>
    <template #description>
      登録すると、Atorie を開いていなくても、Claude Code が Cloud
      の文書を読んだり編集したりできます。
    </template>
    <div v-if="program" class="flex flex-col gap-2 text-xs text-muted">
      <p>
        実装するプロジェクトのフォルダーで、一度だけ実行してください<template v-if="machine"
          >({{ machine }} で)</template
        >。初めて使うときは、ブラウザーでログインの確認が開きます。
      </p>
      <AppCopyField
        :value="`claude mcp add atorie &quot;${program}&quot; mcp`"
        copy-label="コピー"
        copied-label="コピーしました"
      />
      <p>登録したら、Claude Code を開き直して、文書のリンクを入れてこう頼みます。</p>
      <AppCopyField :value="REQUEST" copy-label="コピー" copied-label="コピーしました" />
    </div>
    <p v-else class="text-xs text-muted">
      デスクトップ版の Atorie か Companion につながると、ここに登録用のコマンドが出ます。
    </p>
  </SettingsSection>
</template>
