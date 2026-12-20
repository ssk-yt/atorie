<script setup lang="ts">
import { computed } from 'vue'

import type { CLIStatus } from '@open-pencil/threads/protocol'

import { CLAUDE_SETUP_URL, claudeInstallCommand } from '@/app/threads/live/availability'
import ExternalLink from '@/components/links/ExternalLink.vue'
import AppButton from '@/components/ui/button/AppButton.vue'
import AppCopyField from '@/components/ui/input/AppCopyField.vue'

/**
 * What to do when the Companion finds Claude Code missing or logged out (01 FR-G02, G03): the
 * install command for the machine it runs on, the login step, and the API key instead.
 */
const { claude, platform, place, checking } = defineProps<{
  claude: CLIStatus
  platform?: string
  /** Where the Companion runs, as the panel's 実行する場所 row says; that row names the machine. */
  place: 'own' | 'server' | 'remote'
  checking: boolean
}>()
const emit = defineEmits<{ recheck: [] }>()

const WHERE = { own: 'このパソコンの', server: 'サーバーの', remote: '別のマシンの' } as const
const where = computed(() => WHERE[place])
const shell = computed(() => (platform === 'win32' ? 'PowerShell' : 'ターミナル'))
</script>

<template>
  <div class="flex flex-col gap-2 rounded-md bg-hover/40 p-2 text-2xs" data-test-id="claude-setup">
    <template v-if="!claude.found">
      <p class="text-surface">
        {{ where }}{{ shell }}で次を実行して、Claude Code を入れてください。
      </p>
      <!-- The panel is narrow: the command takes the whole width and wraps only at spaces, so it
           is broken mid-word only where a word, such as the address, is wider than the panel;
           its copy button goes below it. -->
      <AppCopyField
        :value="claudeInstallCommand(platform)"
        copy-label="コピー"
        copied-label="コピーしました"
        :ui="{ root: 'flex-col items-start', value: 'max-w-full break-normal break-words' }"
      />
      <p class="text-muted">
        入れたら、同じ{{ shell }}で <code>claude</code> を起動してログインします。
        <ExternalLink :href="CLAUDE_SETUP_URL">詳しい手順</ExternalLink>
      </p>
    </template>
    <template v-else>
      <p class="text-surface">
        {{ where }}{{ shell }}で <code>claude</code> を起動し、<code>/login</code>
        でログインしてください。
      </p>
      <AppCopyField value="claude" copy-label="コピー" copied-label="コピーしました" />
    </template>
    <p class="text-muted">
      API キーで使うときは、環境変数 <code>ANTHROPIC_API_KEY</code> を設定してから Companion
      を起動し直してください。
    </p>
    <AppButton
      variant="outline"
      size="xs"
      class="self-start"
      :loading="checking"
      data-test-id="claude-recheck"
      @click="emit('recheck')"
    >
      もう一度確かめる
    </AppButton>
  </div>
</template>
