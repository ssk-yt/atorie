<script setup lang="ts">
import { compact } from 'es-toolkit'
import { computed, ref } from 'vue'

import {
  CLI_LABELS,
  cliNameSchema,
  type CLIName,
  type CLIStatus
} from '@open-pencil/threads/protocol'
import { vTestId } from '@open-pencil/vue/testing'

import { toast } from '@/app/shell/ui'
import { chooseCLI, cliReady, companionRuntime, readyCLIs } from '@/app/threads/companion/runtime'
import ProviderLogo from '@/components/settings/provider/ProviderLogo.vue'

import { CLI_LOGOS } from './cli-logos'
import CLISetupSteps from './CLISetupSteps.vue'

/** What the Companion found of each coding agent on its machine, and how to set up one it did not. */
const rows = computed(() =>
  cliNameSchema.options.flatMap((cli) => {
    const status = companionRuntime.hello?.clis[cli]
    return status ? [{ cli, status, says: says(status), elsewhere: other(status) }] : []
  })
)

/** Where else it can run, on a Windows with WSL. */
const other = (status: CLIStatus) => (status.place === 'wsl' ? 'Windows へ' : 'WSL へ')

function says(status: CLIStatus): string {
  if (!status.found) return '見つかりません'
  if (!status.loggedIn) return '未ログイン'
  return compact([
    status.place === 'wsl' ? 'WSL' : null,
    status.version,
    status.apiKey ? 'API キー' : status.plan
  ]).join(' · ')
}

/** The one being changed between Windows' own and the one inside WSL, which may take a while. */
const moving = ref<CLIName | null>(null)
async function move(cli: CLIName, status: CLIStatus) {
  moving.value = cli
  try {
    await chooseCLI(cli, status.place === 'wsl' ? 'here' : 'wsl')
  } catch (error) {
    toast.error(`${CLI_LABELS[cli]} を切り替えられませんでした`)
    console.warn('[threads] could not change where a CLI runs:', error)
  } finally {
    moving.value = null
  }
}

/** The one whose steps show: the one asked for, or Claude Code's while there is none at all. */
const asked = ref<CLIName | null>(null)
const steps = computed(() => {
  if (asked.value && !cliReady(asked.value)) return asked.value
  return readyCLIs().length === 0 ? 'claude' : null
})
</script>

<template>
  <div
    v-for="{ cli, status, says: text, elsewhere } in rows"
    :key="cli"
    class="flex items-center gap-1.5"
  >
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
    <button
      v-if="companionRuntime.hello?.wsl"
      type="button"
      class="shrink-0 text-accent hover:underline disabled:text-muted"
      :disabled="moving !== null"
      v-test-id="`cli-place-${cli}`"
      @click="move(cli, status)"
    >
      {{ moving === cli ? '確認中…' : elsewhere }}
    </button>
  </div>
  <CLISetupSteps v-if="steps" :cli="steps" />
</template>
