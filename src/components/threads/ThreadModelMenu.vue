<script setup lang="ts">
import { compact } from 'es-toolkit'
import { computed, onMounted, ref, useTemplateRef } from 'vue'

import {
  CLI_LABELS,
  cliNameSchema,
  type CLIName,
  type ModelOption
} from '@open-pencil/threads/protocol'
import { vTestId } from '@open-pencil/vue/testing'

import { cliReady } from '@/app/threads/companion/runtime'
import { threadsLive } from '@/app/threads/enabled'
import { liveModel, menuModels, refreshModels } from '@/app/threads/live/models'
import { MODELS } from '@/app/threads/mock/agents'
import ProviderLogo from '@/components/settings/provider/ProviderLogo.vue'

import { CLI_LOGOS } from './cli-logos'
import CLISetupSteps from './CLISetupSteps.vue'

/**
 * The model a thread goes on with: the coding agents at the left, the chosen one's models at the
 * right, and a search over all of them. Changing agent in the middle of a thread is a choice like
 * any other: the conversation goes with it.
 */
const { cli, model } = defineProps<{ cli: CLIName; model: string }>()
const emit = defineEmits<{ choose: [cli: CLIName, model: string] }>()

const CLIS = cliNameSchema.options
const ready = (name: CLIName) => !threadsLive || cliReady(name)
const shown = ref(cli)
const query = ref('')

function modelsOf(name: CLIName): { newest: ModelOption[]; older: ModelOption[] } {
  if (threadsLive) return menuModels(name)
  const newest = MODELS[name].map((id) => ({ id, label: id, aliases: [], efforts: [] }))
  return { newest, older: [] }
}
const chosen = computed(() => (threadsLive ? (liveModel(cli, model)?.id ?? model) : model))

const current = computed(() => modelsOf(shown.value))
const openedOlder = ref(false)
/** The older ones fold away, unless the thread is on one of them. */
const showOlder = computed(
  () =>
    openedOlder.value ||
    (shown.value === cli && current.value.older.some((option) => option.id === chosen.value))
)

/** What the menu lists: the shown agent's models, or those of any agent the search finds. */
const groups = computed(() => {
  const words = compact(query.value.toLowerCase().split(/\s+/))
  if (words.length === 0) {
    const { newest, older } = current.value
    return [{ cli: shown.value, models: showOlder.value ? [...newest, ...older] : newest }]
  }
  return CLIS.filter(ready).flatMap((name) => {
    const { newest, older } = modelsOf(name)
    const models = [...newest, ...older].filter((option) => {
      const text = `${CLI_LABELS[name]} ${option.label} ${option.id}`.toLowerCase()
      return words.every((word) => text.includes(word))
    })
    return models.length > 0 ? [{ cli: name, models }] : []
  })
})

/** Enter takes the first the search found. */
function takeFirst(event: KeyboardEvent) {
  const [first] = groups.value
  if (event.isComposing || !query.value.trim() || !first?.models[0]) return
  emit('choose', first.cli, first.models[0].id)
}

function show(name: CLIName) {
  shown.value = name
  query.value = ''
  openedOlder.value = false
}

const search = useTemplateRef<HTMLInputElement>('search')
onMounted(() => {
  if (threadsLive) void refreshModels()
  // On a phone the keyboard would cover the list.
  if (matchMedia('(pointer: fine)').matches) search.value?.focus()
})
</script>

<template>
  <div class="flex flex-col" data-test-id="model-menu">
    <label class="flex items-center gap-1.5 border-b border-border px-2 py-1.5 text-muted">
      <icon-lucide-search class="size-3 shrink-0" aria-hidden="true" />
      <input
        ref="search"
        v-model="query"
        type="text"
        class="min-w-0 flex-1 bg-transparent text-xs text-surface outline-none placeholder:text-muted"
        placeholder="モデルを検索"
        aria-label="モデルを検索"
        @keydown.enter.prevent="takeFirst"
      />
    </label>
    <div class="flex h-56 min-h-0">
      <div
        role="tablist"
        aria-label="エージェントの種類"
        aria-orientation="vertical"
        class="flex w-32 shrink-0 flex-col gap-0.5 overflow-auto border-e border-border p-1"
      >
        <button
          v-for="name in CLIS"
          :key="name"
          v-test-id="`model-menu-${name}`"
          type="button"
          role="tab"
          :aria-selected="!query && shown === name"
          class="flex items-center gap-1.5 rounded px-1.5 py-1 text-start text-surface hover:bg-hover aria-selected:bg-hover"
          :class="ready(name) ? '' : 'opacity-50'"
          @click="show(name)"
        >
          <ProviderLogo :provider="CLI_LOGOS[name]" class="size-3.5" />
          <span class="truncate">{{ CLI_LABELS[name] }}</span>
        </button>
      </div>
      <div class="min-w-0 flex-1 overflow-auto py-1 whitespace-normal">
        <CLISetupSteps v-if="!query && !ready(shown)" :cli="shown" class="mx-1" />
        <template v-else>
          <template v-for="group in groups" :key="group.cli">
            <div v-if="query" class="px-2 pt-1 pb-0.5 text-[0.6rem] text-muted">
              {{ CLI_LABELS[group.cli] }}
            </div>
            <button
              v-for="option in group.models"
              :key="option.id"
              type="button"
              class="flex w-full items-start gap-1.5 px-2 py-1 text-start hover:bg-hover"
              :aria-pressed="group.cli === cli && option.id === chosen"
              @click="emit('choose', group.cli, option.id)"
            >
              <icon-lucide-check
                class="mt-0.5 size-3 shrink-0"
                :class="group.cli === cli && option.id === chosen ? 'text-surface' : 'invisible'"
                aria-hidden="true"
              />
              <span class="min-w-0">
                <span class="block truncate text-surface">{{ option.label }}</span>
                <span v-if="option.description" class="block truncate text-muted">{{
                  option.description
                }}</span>
              </span>
            </button>
          </template>
          <button
            v-if="!query && current.older.length > 0 && !showOlder"
            type="button"
            class="flex w-full items-center gap-1.5 px-2 py-1 text-start text-muted hover:bg-hover hover:text-surface"
            data-test-id="model-menu-older"
            @click="openedOlder = true"
          >
            <icon-lucide-chevron-right
              data-direction="reading"
              class="size-3 shrink-0"
              aria-hidden="true"
            />以前のモデル ({{ current.older.length }})
          </button>
          <p v-if="query && groups.length === 0" class="px-2 py-1 text-muted">
            見つかりませんでした
          </p>
          <p v-else-if="!query && current.newest.length === 0" class="px-2 py-1 text-muted">
            読み込んでいます…
          </p>
        </template>
      </div>
    </div>
  </div>
</template>
