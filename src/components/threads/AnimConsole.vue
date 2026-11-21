<script setup lang="ts">
import { computed } from 'vue'

import { useEditorStore } from '@/app/editor/active-store'
import { MULTI_TAB, tabAnims, toggle, type AnimCommon } from '@/app/threads/mock/anim'
import { openThread, threadById } from '@/app/threads/mock/store'
import Tip from '@/components/ui/overlay/Tip.vue'

import Avatar from './Avatar.vue'
import NumberSlider from './NumberSlider.vue'

/**
 * The animation console for one tab: one animation, or the multiple selection's. The shared items (the editor's own: speed, loop,
 * play while hovered, delay) show whenever any animation is selected, and change all of them at
 * once; the items an agent wrote for one animation show only when exactly one is selected.
 * Every change reaches the running animation at once.
 */
const { tabId } = defineProps<{ tabId: string }>()
const store = useEditorStore()
const layers = computed(() => tabAnims(tabId))
const single = computed(() => (layers.value.length === 1 ? layers.value[0] : null))
const allPlaying = computed(() => layers.value.length > 0 && layers.value.every((l) => l.playing))
// Layers without an animation in the selection, mentioned on the multiple-selection tab only.
const someOther = computed(() =>
  tabId === MULTI_TAB ? Math.max(0, store.state.selectedIds.size - layers.value.length) : 0
)

const SPEEDS = [0.25, 0.5, 1, 1.5, 2]
const maker = computed(() => (single.value ? threadById(single.value.threadId) : undefined))

/** A shared value across the selection, or null when they differ. */
function shared<K extends keyof AnimCommon>(key: K): AnimCommon[K] | null {
  const values = layers.value.map((l) => l.common[key])
  return values.every((v) => v === values[0]) ? values[0] : null
}
function setShared<K extends keyof AnimCommon>(key: K, value: AnimCommon[K]) {
  for (const layer of layers.value) layer.common[key] = value
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col overflow-auto text-xs text-surface">
    <!-- Nothing animated selected -->
    <div
      v-if="layers.length === 0"
      class="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-muted"
    >
      <icon-lucide-clapperboard class="size-6" aria-hidden="true" />
      <span>アニメーションを選ぶと設定が出ます</span>
    </div>

    <template v-else>
      <!-- What is selected, and one play/stop for all of it -->
      <div class="flex items-center gap-2 border-b border-border px-3 py-2">
        <span v-if="single" class="size-3 shrink-0 rounded" :style="{ background: single.color }" />
        <icon-lucide-layers v-else class="size-3.5 shrink-0 text-muted" aria-hidden="true" />
        <div class="min-w-0 flex-1">
          <div class="truncate font-semibold">
            {{ single ? single.name : `${layers.length} 個のアニメーション` }}
          </div>
          <div v-if="someOther > 0" class="text-2xs text-muted">
            ほかに {{ someOther }} 個のレイヤー(アニメーションなし)
          </div>
        </div>
        <Tip :label="allPlaying ? '停止' : layers.length > 1 ? `${layers.length} 個を再生` : '再生'"
          ><button
            :aria-label="
              allPlaying ? '停止' : layers.length > 1 ? `${layers.length} 個を再生` : '再生'
            "
            type="button"
            class="flex size-7 items-center justify-center rounded-full bg-accent text-white hover:brightness-110"
            @click="toggle(layers.map((l) => l.nodeId))"
          >
            <icon-lucide-square v-if="allPlaying" class="size-3 fill-current" aria-hidden="true" />
            <icon-lucide-play
              v-else
              class="ms-0.5 size-3.5 fill-current"
              aria-hidden="true"
            /></button
        ></Tip>
      </div>

      <!-- Shared: the editor's own items, the same for every animation -->
      <section class="flex flex-col gap-3 border-b border-border px-3 py-3">
        <label class="flex items-center justify-between gap-3">
          <span>速度</span>
          <span class="flex gap-0.5 rounded-md bg-input p-0.5">
            <button
              v-for="s in SPEEDS"
              :key="s"
              type="button"
              class="rounded px-1.5 py-0.5 text-2xs tabular-nums text-muted hover:text-surface data-[on]:bg-hover data-[on]:text-surface"
              :data-on="shared('speed') === s || undefined"
              @click="setShared('speed', s)"
            >
              {{ s }}×
            </button>
          </span>
        </label>
        <label class="flex items-center justify-between">
          <span>繰り返し</span>
          <span class="flex items-center gap-2">
            <span v-if="shared('loop') === null" class="text-2xs text-muted">混在</span>
            <input
              type="checkbox"
              class="accent-accent"
              :checked="shared('loop') === true"
              @change="setShared('loop', ($event.target as HTMLInputElement).checked)"
            />
          </span>
        </label>
        <Tip label="止めていても、ポインタを乗せている間だけ動かします"
          ><label class="flex items-center justify-between">
            <span>ホバー中に再生</span>
            <span class="flex items-center gap-2">
              <span v-if="shared('hoverPlay') === null" class="text-2xs text-muted">混在</span>
              <input
                type="checkbox"
                class="accent-accent"
                :checked="shared('hoverPlay') === true"
                @change="setShared('hoverPlay', ($event.target as HTMLInputElement).checked)"
              />
            </span> </label
        ></Tip>
        <NumberSlider
          label="開始の遅れ"
          :value="shared('delay')"
          :min="0"
          :max="2000"
          :step="50"
          unit="ms"
          @change="setShared('delay', $event)"
        />
      </section>

      <!-- This one's own: written by the agent that made it -->
      <section v-if="single" class="flex flex-col gap-3 px-3 py-3">
        <template v-for="param in single.params" :key="param.key">
          <NumberSlider
            v-if="param.type === 'range'"
            :label="param.label"
            :value="param.value"
            :min="param.min"
            :max="param.max"
            :step="param.step"
            :unit="param.unit"
            @change="param.value = $event"
          />
          <label
            v-else-if="param.type === 'select'"
            class="flex items-center justify-between gap-3"
          >
            <span>{{ param.label }}</span>
            <select
              v-model="param.value"
              class="max-w-40 min-w-0 rounded border border-border bg-input px-1.5 py-1 text-2xs"
            >
              <option v-for="option in param.options" :key="option" :value="option">
                {{ param.labels?.[option] ?? option }}
              </option>
            </select>
          </label>
          <label v-else-if="param.type === 'toggle'" class="flex items-center justify-between">
            <span>{{ param.label }}</span>
            <input v-model="param.value" type="checkbox" class="accent-accent" />
          </label>
          <label
            v-else-if="param.type === 'number'"
            class="flex items-center justify-between gap-3"
          >
            <span>{{ param.label }}</span>
            <span class="flex items-center gap-1">
              <input
                v-model.number="param.value"
                type="number"
                :step="param.step"
                class="w-20 rounded border border-border bg-input px-1.5 py-1 text-end text-2xs tabular-nums"
              />
              <span v-if="param.unit" class="text-2xs text-muted">{{ param.unit }}</span>
            </span>
          </label>
          <label v-else-if="param.type === 'text'" class="flex items-center justify-between gap-3">
            <span>{{ param.label }}</span>
            <input
              v-model.lazy="param.value"
              type="text"
              class="max-w-40 min-w-0 rounded border border-border bg-input px-1.5 py-1 text-2xs"
            />
          </label>
          <label v-else class="flex items-center justify-between">
            <span>{{ param.label }}</span>
            <input
              v-model="param.value"
              type="color"
              class="h-6 w-8 cursor-pointer rounded border border-border bg-transparent"
            />
          </label>
        </template>
        <!-- Who made it: the cell's own thread, under the board's orchestrating one -->
        <div class="flex items-center gap-1 pt-1 text-2xs text-muted">
          <Tip v-if="maker" :label="`作ったスレッドを開く: ${maker.title}`"
            ><button
              type="button"
              class="flex min-w-0 items-center gap-1.5 rounded-md border border-border bg-input px-2 py-1 text-surface hover:border-accent/60 hover:bg-hover"
              @click="openThread(maker.id)"
            >
              <Avatar :name="maker.agent.name" :color="maker.agent.color" ai size="sm" />
              <span class="truncate">{{ maker.title }}</span>
              <icon-lucide-arrow-up-right
                class="size-3 shrink-0 text-muted"
                aria-hidden="true"
              /></button
          ></Tip>
          <Tip label="項目を増やすよう、このスレッドで頼む"
            ><button
              aria-label="項目を増やすよう、このスレッドで頼む"
              type="button"
              class="ms-auto rounded p-1 hover:bg-hover hover:text-surface"
              @click="maker && openThread(maker.id)"
            >
              <icon-lucide-plus class="size-3.5" aria-hidden="true" /></button
          ></Tip>
        </div>
      </section>
      <p v-else class="px-3 py-3 text-2xs text-muted">
        ほかの項目は、1 つだけ選んでいるときに出ます。
      </p>
    </template>
  </div>
</template>
