<script setup lang="ts">
import { computed, ref } from 'vue'

import {
  CLI_LABELS,
  cliNameSchema,
  type CLIName,
  type CLIStatus
} from '@open-pencil/threads/protocol'

import { cliReady, companionRuntime, readyCLIs } from '@/app/threads/companion/runtime'
import { cliSummary } from '@/app/threads/live/availability'
import ProviderLogo from '@/components/settings/provider/ProviderLogo.vue'

import { CLI_LOGOS } from './cli-logos'
import CLISetupSteps from './CLISetupSteps.vue'

/** What the Companion found of each coding agent on its machine, and how to set up one it did not. */
const rows = computed(() =>
  cliNameSchema.options.flatMap((cli) => {
    const status = companionRuntime.hello?.clis[cli]
    return status ? [{ cli, status, says: says(status) }] : []
  })
)

/** What it is. One inside WSL says so in place of its plan, which `CLIPlaceSection` shows. */
const says = (status: CLIStatus) =>
  status.place === 'wsl' && status.found && status.loggedIn && status.version
    ? `WSL · ${status.version}`
    : cliSummary(status)

/** The one whose steps show: the one asked for, or Claude Code's while there is none at all. */
const asked = ref<CLIName | null>(null)
const steps = computed(() => {
  if (asked.value && !cliReady(asked.value)) return asked.value
  return readyCLIs().length === 0 ? 'claude' : null
})
</script>

<template>
  <div v-for="{ cli, status, says: text } in rows" :key="cli" class="flex items-center gap-1.5">
    <ProviderLogo :provider="CLI_LOGOS[cli]" class="size-3.5 text-muted" />
    <span class="shrink-0 text-muted">{{ CLI_LABELS[cli] }}</span>
    <span class="ms-auto truncate" :class="cliReady(cli) ? 'text-surface' : 'text-muted'">{{
      text
    }}</span>
    <button
      v-if="!cliReady(cli) && steps !== cli"
      type="button"
      class="shrink-0 text-accent hover:underline"
      @click="asked = cli"
    >
      {{ status.found ? 'ログイン' : '入れ方' }}
    </button>
  </div>
  <CLISetupSteps v-if="steps" :cli="steps" />
</template>
