<script setup lang="ts">
import { computed, ref, watch } from 'vue'

import { CLI_LABELS, type CLIName } from '@open-pencil/threads/protocol'

import { toast } from '@/app/shell/ui'
import { agentsWithWSL } from '@/app/threads/companion/agent-access'
import { chooseCLI, companionRuntime } from '@/app/threads/companion/runtime'
import { cliSummary } from '@/app/threads/live/availability'
import SettingsGroup from '@/components/settings/layout/SettingsGroup.vue'
import SettingsRow from '@/components/settings/layout/SettingsRow.vue'
import SettingsSection from '@/components/settings/layout/SettingsSection.vue'
import ProviderLogo from '@/components/settings/provider/ProviderLogo.vue'
import AppSwitch from '@/components/ui/toggle/AppSwitch.vue'

import { CLI_LOGOS } from './cli-logos'

/**
 * Whether threads run on the coding agents inside WSL rather than Windows' own (fork, docs/03
 * §3.6). Only those in both are here: one in a single place runs there, with nothing to choose.
 */

const inBoth = ref<CLIName[]>([])
watch(
  () => [companionRuntime.hello?.wsl, companionRuntime.connections],
  async () => {
    try {
      const where = await agentsWithWSL()
      inBoth.value = where ? where.here.filter((cli) => where.wsl.includes(cli)) : []
    } catch (error) {
      console.warn('[threads] could not look for the CLIs in WSL:', error)
    }
  },
  { immediate: true }
)

/** The one being changed, and to what: WSL may have to start first. */
const moving = ref<{ cli: CLIName; wsl: boolean } | null>(null)

const rows = computed(() =>
  inBoth.value.flatMap((cli) => {
    const status = companionRuntime.hello?.clis[cli]
    if (!status) return []
    const target = moving.value?.cli === cli ? moving.value : null
    return [
      {
        cli,
        wsl: target?.wsl ?? status.place === 'wsl',
        description: target ? '確認しています…' : cliSummary(status)
      }
    ]
  })
)

async function move(cli: CLIName, wsl: boolean) {
  moving.value = { cli, wsl }
  try {
    await chooseCLI(cli, wsl ? 'wsl' : 'here')
  } catch (error) {
    toast.error(`${CLI_LABELS[cli]} を切り替えられませんでした`)
    console.warn('[threads] could not change where a CLI runs:', error)
  } finally {
    moving.value = null
  }
}
</script>

<template>
  <SettingsSection v-if="rows.length">
    <template #title>WSL で動かす</template>
    <template #description
      >オンにすると、Windows ではなく WSL の中に入れたもので動かします</template
    >
    <SettingsGroup data-test-id="cli-places">
      <SettingsRow v-for="{ cli, wsl, description } in rows" :key="cli" :description="description">
        <template #label>
          <span class="flex items-center gap-1.5">
            <ProviderLogo :provider="CLI_LOGOS[cli]" class="size-3.5 text-muted" />
            {{ CLI_LABELS[cli] }}
          </span>
        </template>
        <AppSwitch
          :model-value="wsl"
          :label="`${CLI_LABELS[cli]} を WSL で動かす`"
          :disabled="moving !== null"
          @update:model-value="move(cli, $event)"
        />
      </SettingsRow>
    </SettingsGroup>
  </SettingsSection>
</template>
