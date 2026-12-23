<script setup lang="ts">
import { computed, ref } from 'vue'

import { CLI_LABELS, type CLIName } from '@open-pencil/threads/protocol'

import { companionRuntime, recheckCompanion } from '@/app/threads/companion/runtime'
import { CLI_SETUP, installCommand } from '@/app/threads/live/availability'
import ExternalLink from '@/components/links/ExternalLink.vue'
import AppButton from '@/components/ui/button/AppButton.vue'
import AppCopyField from '@/components/ui/input/AppCopyField.vue'

/**
 * What to do when the Companion finds a CLI missing or logged out (01 FR-G02, G03): the install
 * command for the machine it runs on, and the login step.
 */
const { cli } = defineProps<{ cli: CLIName }>()

const WHERE = { own: 'このパソコンの', server: 'サーバーの', remote: '別のマシンの' } as const
const label = computed(() => CLI_LABELS[cli])
const found = computed(() => companionRuntime.hello?.clis[cli]?.found ?? false)
const inWSL = computed(() => companionRuntime.hello?.clis[cli]?.place === 'wsl')
const platform = computed(() => (inWSL.value ? 'linux' : companionRuntime.hello?.platform))
const shell = computed(() => {
  if (inWSL.value) return 'WSL'
  return platform.value === 'win32' ? 'PowerShell' : 'ターミナル'
})
const place = computed(() => WHERE[companionRuntime.place ?? 'server'] + shell.value)

const checking = ref(false)
async function recheck() {
  checking.value = true
  try {
    await recheckCompanion()
  } catch (error) {
    // The connection dropped; reconnecting says hello again.
    console.warn('[threads] could not ask the Companion again:', error)
  } finally {
    checking.value = false
  }
}
</script>

<template>
  <div class="flex flex-col gap-2 rounded-md bg-hover/40 p-2 text-2xs" data-test-id="cli-setup">
    <template v-if="!found">
      <p class="text-surface">{{ place }}で次を実行して、{{ label }} を入れてください。</p>
      <!-- The panel is narrow: the command takes the whole width and wraps only at spaces, so it
           is broken mid-word only where a word, such as the address, is wider than the panel;
           its copy button goes below it. -->
      <AppCopyField
        :value="installCommand(cli, platform)"
        copy-label="コピー"
        copied-label="コピーしました"
        :ui="{ root: 'flex-col items-start', value: 'max-w-full break-normal break-words' }"
      />
      <p class="text-muted">
        入れたら、同じ{{ shell }}で
        <code>{{ CLI_SETUP[cli].login }}</code> を実行してログインします。
        <ExternalLink :href="CLI_SETUP[cli].guide">詳しい手順</ExternalLink>
      </p>
    </template>
    <template v-else>
      <p class="text-surface">{{ place }}で次を実行して、{{ label }} にログインしてください。</p>
      <AppCopyField
        :value="CLI_SETUP[cli].login"
        copy-label="コピー"
        copied-label="コピーしました"
      />
    </template>
    <p v-if="cli === 'claude'" class="text-muted">
      API キーで使うときは、環境変数 <code>ANTHROPIC_API_KEY</code> を設定してから Companion
      を起動し直してください。
    </p>
    <AppButton
      variant="outline"
      size="xs"
      class="self-start"
      :loading="checking"
      data-test-id="cli-recheck"
      @click="recheck"
    >
      もう一度確かめる
    </AppButton>
  </div>
</template>
