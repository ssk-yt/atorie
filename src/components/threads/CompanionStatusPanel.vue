<script setup lang="ts">
import { ref } from 'vue'

import { companionRuntime } from '@/app/threads/companion/runtime'
import { companionHint } from '@/app/threads/live/availability'
import { MAX_PARALLEL, setMaxParallel } from '@/app/threads/live/hints'
import { editGeneral } from '@/app/threads/mock/agents'
import IconButton from '@/components/ui/button/IconButton.vue'
import Tip from '@/components/ui/overlay/Tip.vue'

import CLIStatusRows from './CLIStatusRows.vue'

/**
 * Whether this machine's Companion answers, and what it found of the coding agents, at the top of the
 * threads tab outside the mock. The live session connects; this only shows it.
 */

const STATUS_LABEL = {
  idle: '未接続',
  none: '未接続',
  connecting: '接続中…',
  connected: '接続済み',
  unavailable: '接続できません',
  mismatch: '版が合いません'
} as const

/** Where threads run, as `companionRuntime.place` says it. */
const PLACE_LABEL = {
  own: 'このパソコン',
  server: 'サーバー',
  remote: '別のマシン'
} as const

/**
 * A Companion's build as the panel says it: when a build for release was made, in this machine's
 * time; one that is not, as a development one, which does not update itself.
 */
function buildLabel(version: string): string {
  const made = Date.parse(version)
  if (Number.isNaN(made)) return '開発版(自動で更新しません)'
  return new Date(made).toLocaleString('ja-JP', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })
}

/** While the Companion takes a new limit: the buttons wait for its answer. */
const ceilingBusy = ref(false)

/** Raises or lowers how many threads this machine runs at once, by one. */
async function stepCeiling(by: 1 | -1) {
  const now = companionRuntime.hello?.limits.maxParallel
  if (now === undefined) return
  ceilingBusy.value = true
  try {
    await setMaxParallel(Math.min(MAX_PARALLEL, Math.max(1, now + by)))
  } catch (error) {
    console.warn('[threads] could not change how many threads run at once:', error)
  } finally {
    ceilingBusy.value = false
  }
}
</script>

<template>
  <div class="flex flex-col gap-2 px-3 py-3 text-xs" data-test-id="companion-status">
    <div class="flex items-center gap-2">
      <span class="shrink-0 text-muted">Companion</span>
      <Tip :label="companionRuntime.reason ?? undefined" :disabled="!companionRuntime.reason">
        <span class="ms-auto text-surface">{{ STATUS_LABEL[companionRuntime.status] }}</span>
      </Tip>
      <!-- Fork: this machine's settings, such as Windows' agents or those in WSL -->
      <IconButton
        v-if="companionRuntime.hello"
        class="-my-1 size-5"
        label="スレッドの設定"
        data-test-id="companion-settings"
        @click="editGeneral"
      >
        <icon-lucide-settings class="size-3" aria-hidden="true" />
      </IconButton>
    </div>
    <template v-if="companionRuntime.hello">
      <!-- Fork: the build a Companion made for release is, which updates itself -->
      <div class="flex items-center gap-2" data-test-id="companion-build">
        <span class="shrink-0 text-muted">Companion の版</span>
        <span class="ms-auto truncate text-surface tabular-nums">{{
          buildLabel(companionRuntime.hello.companionVersion)
        }}</span>
      </div>
      <div class="flex items-center gap-2" data-test-id="companion-place">
        <span class="shrink-0 text-muted">実行する場所</span>
        <span class="ms-auto truncate text-surface">
          {{ PLACE_LABEL[companionRuntime.place ?? 'server'] }}
          <template v-if="companionRuntime.hello.machine">
            · {{ companionRuntime.hello.machine }}</template
          >
        </span>
      </div>
      <CLIStatusRows />
      <!-- Fork: the limit changes here, as in 全般, a step at a time -->
      <div class="flex items-center gap-1" data-test-id="companion-ceiling">
        <span class="shrink-0 text-muted">同時に動かす上限</span>
        <IconButton
          class="ms-auto size-5"
          label="上限を 1 減らす"
          :disabled="ceilingBusy || companionRuntime.hello.limits.maxParallel <= 1"
          @click="stepCeiling(-1)"
        >
          <icon-lucide-minus class="size-3" aria-hidden="true" />
        </IconButton>
        <span class="w-5 text-center text-surface tabular-nums">{{
          companionRuntime.hello.limits.maxParallel
        }}</span>
        <IconButton
          class="size-5"
          label="上限を 1 増やす"
          :disabled="ceilingBusy || companionRuntime.hello.limits.maxParallel >= MAX_PARALLEL"
          @click="stepCeiling(1)"
        >
          <icon-lucide-plus class="size-3" aria-hidden="true" />
        </IconButton>
      </div>
    </template>
    <!-- What to do when this machine cannot run threads now -->
    <p v-if="companionHint()" class="text-2xs text-warning" data-test-id="companion-hint">
      {{ companionHint() }}
    </p>
  </div>
</template>
