<script setup lang="ts">
import * as v from 'valibot'
import { computed, ref } from 'vue'

import {
  CLI_LABELS,
  cliNameSchema,
  cliPlaceSchema,
  type CLIName,
  type CLIPlace
} from '@open-pencil/threads/protocol'

import { toast } from '@/app/shell/ui'
import { chooseCLI, companionRuntime } from '@/app/threads/companion/runtime'
import { cliSummary } from '@/app/threads/live/availability'
import SettingsGroup from '@/components/settings/layout/SettingsGroup.vue'
import SettingsRow from '@/components/settings/layout/SettingsRow.vue'
import SettingsSection from '@/components/settings/layout/SettingsSection.vue'
import ProviderLogo from '@/components/settings/provider/ProviderLogo.vue'
import SegmentedControl from '@/components/ui/select/SegmentedControl.vue'

import { CLI_LOGOS } from './cli-logos'

/**
 * Whether threads run on Windows' own coding agents or on those inside WSL (fork, docs/03 §3.6),
 * one by one. Shows only where the Companion's machine has a WSL.
 */

/** The one being changed, and to where: WSL may have to start first. */
const moving = ref<{ cli: CLIName; place: CLIPlace } | null>(null)

const rows = computed(() =>
  cliNameSchema.options.flatMap((cli) => {
    const status = companionRuntime.hello?.clis[cli]
    if (!status) return []
    const target = moving.value?.cli === cli ? moving.value.place : null
    return [
      {
        cli,
        place: target ?? status.place ?? 'here',
        description: target ? '確認しています…' : cliSummary(status)
      }
    ]
  })
)
const options = computed(() =>
  [
    { value: 'here', label: 'Windows' },
    { value: 'wsl', label: 'WSL' }
  ].map((option) => ({ ...option, disabled: moving.value !== null }))
)

async function move(cli: CLIName, value: string) {
  const place = v.parse(cliPlaceSchema, value)
  moving.value = { cli, place }
  try {
    await chooseCLI(cli, place)
  } catch (error) {
    toast.error(`${CLI_LABELS[cli]} を切り替えられませんでした`)
    console.warn('[threads] could not change where a CLI runs:', error)
  } finally {
    moving.value = null
  }
}
</script>

<template>
  <SettingsSection v-if="companionRuntime.hello?.wsl">
    <template #title>エージェントの場所</template>
    <template #description>Windows と WSL のどちらに入っているものでスレッドを動かすか</template>
    <SettingsGroup data-test-id="cli-places">
      <SettingsRow
        v-for="{ cli, place, description } in rows"
        :key="cli"
        :description="description"
      >
        <template #label>
          <span class="flex items-center gap-1.5">
            <ProviderLogo :provider="CLI_LOGOS[cli]" class="size-3.5 text-muted" />
            {{ CLI_LABELS[cli] }}
          </span>
        </template>
        <SegmentedControl
          :model-value="place"
          :options="options"
          :label="`${CLI_LABELS[cli]} の場所`"
          @change="move(cli, $event)"
        />
      </SettingsRow>
    </SettingsGroup>
  </SettingsSection>
</template>
