<script setup lang="ts">
import { onClickOutside, useEventListener } from '@vueuse/core'
import { compact as present } from 'es-toolkit'
import { computed, reactive, ref, useTemplateRef, watch } from 'vue'

import type { CLIName } from '@open-pencil/threads/protocol'
import { useOverlayOpen } from '@open-pencil/vue/lifecycle/overlays'

import { threadsLive } from '@/app/threads/enabled'
import {
  chooseLiveModel,
  chooseLiveSetting,
  liveModel,
  liveSession,
  modelLabel
} from '@/app/threads/live/session'
import { agentDef, EFFORTS, MODELS, runtimeOf } from '@/app/threads/mock/agents'
import type { MockThread } from '@/app/threads/mock/store'
import ProviderLogo from '@/components/settings/provider/ProviderLogo.vue'
import Tip from '@/components/ui/overlay/Tip.vue'

import { CLI_LOGOS } from './cli-logos'
import ThreadModelMenu from './ThreadModelMenu.vue'
import ThreadRunPopover from './ThreadRunPopover.vue'

/**
 * What a thread's next message runs with: the coding agent and its model, the effort and the
 * permission mode. `compact`: in a compact place (the right panel), they share one button.
 */
const { thread, compact = false } = defineProps<{ thread: MockThread; compact?: boolean }>()
/** Whether one of the menus is open, which Escape closes first. */
const open = defineModel<boolean>('open', { default: false })

const LABELS = {
  all: 'モデル · Effort · 権限モード',
  model: 'モデル(エージェントの種類も選べます)',
  effort: 'Effort(思考の深さ)',
  mode: '権限モード'
}
const MODES = [
  { value: 'auto', label: 'Auto', hint: '設計ツールは自動許可、それ以外は確認' },
  { value: 'ask', label: 'Ask', hint: '編集のたびに確認' },
  { value: 'plan', label: 'Plan', hint: '計画だけ立てて編集しない' }
] as const

const def = agentDef(thread.agent.name)
const usualCLI = runtimeOf(thread.agent.name)
// The mock keeps its choices here; live ones go with the thread's next message.
const mockSession = reactive({
  cli: usualCLI,
  model: thread.session?.model ?? def?.model ?? MODELS[usualCLI][0],
  effort: (thread.session?.effort ?? def?.effort ?? 'medium') as string,
  mode: thread.session?.mode ?? 'auto'
})
const session = computed(() => (threadsLive ? liveSession(thread) : mockSession))
/** The effort levels the chosen model takes; none for one that has none to choose. */
const EFFORTS_FOR = computed(() => {
  const { cli, model } = session.value
  const live = threadsLive ? liveModel(cli, model)?.efforts : undefined
  return live?.map((effort) => ({ value: effort, label: effort })) ?? EFFORTS[cli]
})
/** The chosen model's name: live models are chosen by ID. */
const shownModel = computed(() => {
  const { model } = session.value
  return (threadsLive ? modelLabel(model) : model) || 'モデル'
})
const summary = computed(() =>
  present([
    shownModel.value,
    EFFORTS_FOR.value.length > 0 ? session.value.effort : '',
    MODES.find((mode) => mode.value === session.value.mode)?.label
  ]).join(' · ')
)

const openMenu = ref<'model' | 'effort' | 'mode' | 'all' | null>(null)
watch(openMenu, (menu) => (open.value = menu !== null))
const menus = useTemplateRef<HTMLElement>('menus')
onClickOutside(menus, () => {
  // The two that open over the window close by themselves.
  if (openMenu.value === 'effort' || openMenu.value === 'mode') openMenu.value = null
})
/** What opens one of the two larger menus, which stand over the window rather than in it. */
const popover = (menu: 'model' | 'all') => ({
  label: LABELS[menu],
  open: openMenu.value === menu,
  'onUpdate:open': (now: boolean) => (openMenu.value = now ? menu : null)
})
// Open, it has the keys: Escape closes it rather than stop the thread or clear the selection.
useOverlayOpen(() => openMenu.value !== null)
useEventListener('keydown', (event) => {
  if (event.key === 'Escape') openMenu.value = null
})

/** A choice from the effort or mode menu; `close` closes the menu after it. */
function choose(key: 'effort' | 'mode', value: string, close = true) {
  if (threadsLive) chooseLiveSetting(thread, key, value)
  else if (key === 'effort') mockSession.effort = value
  else if (value === 'auto' || value === 'ask' || value === 'plan') mockSession.mode = value
  if (close) openMenu.value = null
}

function chooseModel(cli: CLIName, model: string, close = true) {
  if (threadsLive) chooseLiveModel(thread, cli, model)
  else Object.assign(mockSession, { cli, model })
  if (close) openMenu.value = null
}
</script>

<template>
  <div ref="menus" class="flex min-w-0 items-center gap-0.5" :class="compact ? 'flex-1' : ''">
    <!-- Narrow (docked): the three in one button, opening one menu -->
    <ThreadRunPopover v-if="compact" v-bind="popover('all')" class="min-w-0 flex-1">
      <template #trigger>
        <button
          type="button"
          class="flex max-w-full items-center gap-1 rounded px-1.5 py-1 hover:bg-hover hover:text-surface"
          data-test-id="thread-model"
        >
          <ProviderLogo :provider="CLI_LOGOS[session.cli]" class="size-3.5" />
          <span class="truncate">{{ summary }}</span>
        </button>
      </template>
      <div class="pb-1">
        <ThreadModelMenu
          class="border-b border-border"
          :cli="session.cli"
          :model="session.model"
          @choose="(cli, model) => chooseModel(cli, model, false)"
        />
        <div
          v-if="EFFORTS_FOR.length > 0"
          class="flex items-center gap-1.5 px-2 pt-1.5 pb-0.5 text-[0.6rem] text-muted"
        >
          <icon-lucide-brain class="size-3" aria-hidden="true" />Effort
        </div>
        <div v-if="EFFORTS_FOR.length > 0" class="flex px-2 py-1">
          <button
            v-for="e in EFFORTS_FOR"
            :key="e.value"
            type="button"
            class="flex-1 basis-0 border border-border py-0.5 text-center text-[0.6rem] text-muted first:rounded-s last:rounded-e hover:text-surface data-[on]:bg-accent data-[on]:text-white"
            :data-on="session.effort === e.value || undefined"
            @click="choose('effort', e.value, false)"
          >
            {{ e.label }}
          </button>
        </div>
        <div
          class="mt-1 flex items-center gap-1.5 border-t border-border px-2 pt-1.5 pb-0.5 text-[0.6rem] text-muted"
        >
          <icon-lucide-shield-check class="size-3" aria-hidden="true" />権限モード
        </div>
        <button
          v-for="m in MODES"
          :key="m.value"
          type="button"
          class="flex w-full items-start gap-2 px-2 py-1 text-start hover:bg-hover"
          @click="choose('mode', m.value, false)"
        >
          <icon-lucide-check
            class="mt-0.5 size-3 shrink-0"
            :class="session.mode === m.value ? '' : 'invisible'"
            aria-hidden="true"
          />
          <span
            ><span class="text-surface">{{ m.label }}</span
            ><br /><span class="text-muted">{{ m.hint }}</span></span
          >
        </button>
      </div>
    </ThreadRunPopover>
    <template v-else>
      <!-- Model -->
      <ThreadRunPopover v-bind="popover('model')">
        <template #trigger>
          <button
            type="button"
            class="flex items-center gap-1 rounded px-1.5 py-1 hover:bg-hover hover:text-surface"
            data-test-id="thread-model"
          >
            <ProviderLogo :provider="CLI_LOGOS[session.cli]" class="size-3.5" />
            <span>{{ shownModel }}</span>
            <icon-lucide-chevron-down class="size-3" aria-hidden="true" />
          </button>
        </template>
        <ThreadModelMenu :cli="session.cli" :model="session.model" @choose="chooseModel" />
      </ThreadRunPopover>

      <!-- Effort -->
      <div v-if="EFFORTS_FOR.length > 0" class="relative">
        <Tip :label="LABELS.effort"
          ><button
            type="button"
            class="flex items-center gap-1 rounded px-1.5 py-1 hover:bg-hover hover:text-surface"
            @click="openMenu = openMenu === 'effort' ? null : 'effort'"
          >
            <icon-lucide-brain class="size-3.5" aria-hidden="true" />
            <span>{{ session.effort }}</span>
            <icon-lucide-chevron-down class="size-3" aria-hidden="true" /></button
        ></Tip>
        <ul
          v-if="openMenu === 'effort'"
          class="absolute bottom-full inset-s-0 z-10 mb-1 w-28 rounded-md border border-border bg-panel py-1 shadow-xl"
        >
          <li v-for="e in EFFORTS_FOR" :key="e.value">
            <button
              type="button"
              class="flex w-full items-center gap-2 px-2 py-1 text-start hover:bg-hover"
              @click="choose('effort', e.value)"
            >
              <icon-lucide-check
                class="size-3"
                :class="session.effort === e.value ? '' : 'invisible'"
                aria-hidden="true"
              />{{ e.label }}
            </button>
          </li>
        </ul>
      </div>

      <!-- Permission mode -->
      <div class="relative">
        <Tip :label="LABELS.mode"
          ><button
            type="button"
            class="flex items-center gap-1 rounded px-1.5 py-1 hover:bg-hover hover:text-surface"
            @click="openMenu = openMenu === 'mode' ? null : 'mode'"
          >
            <icon-lucide-shield-check class="size-3.5" aria-hidden="true" />
            <span>{{ MODES.find((m) => m.value === session.mode)?.label }}</span>
            <icon-lucide-chevron-down class="size-3" aria-hidden="true" /></button
        ></Tip>
        <ul
          v-if="openMenu === 'mode'"
          class="absolute bottom-full inset-s-0 z-10 mb-1 w-56 rounded-md border border-border bg-panel py-1 shadow-xl"
        >
          <li v-for="m in MODES" :key="m.value">
            <button
              type="button"
              class="flex w-full items-start gap-2 px-2 py-1 text-start hover:bg-hover"
              @click="choose('mode', m.value)"
            >
              <icon-lucide-check
                class="mt-0.5 size-3 shrink-0"
                :class="session.mode === m.value ? '' : 'invisible'"
                aria-hidden="true"
              />
              <span
                ><span class="text-surface">{{ m.label }}</span
                ><br /><span class="text-muted">{{ m.hint }}</span></span
              >
            </button>
          </li>
        </ul>
      </div>
    </template>
  </div>
</template>
