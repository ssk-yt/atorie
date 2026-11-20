<script setup lang="ts">
import { uniq } from 'es-toolkit'
import { computed, ref } from 'vue'

import type { MockToolCall } from '@/app/threads/mock/store'

/**
 * One assistant turn's tool calls as a single line; opening it shows every call with what went
 * in and what came back, so there is one toggle rather than one per call.
 */
const { tools } = defineProps<{ tools: MockToolCall[] }>()
const open = ref(false)

const summary = computed(() => {
  const names = uniq(tools.map((t) => t.name))
  return names.slice(0, 3).join(', ') + (names.length > 3 ? ` +${names.length - 3}` : '')
})
const running = computed(() => tools.some((t) => t.status === 'running'))
const failed = computed(() => tools.some((t) => t.status === 'error'))
</script>

<template>
  <div class="rounded-md border border-border/70 bg-input/60 text-2xs">
    <button
      type="button"
      class="flex w-full items-center gap-2 px-2 py-1.5 text-start text-muted hover:text-surface"
      :aria-expanded="open"
      @click="open = !open"
    >
      <icon-lucide-chevron-right
        data-direction="reading"
        class="size-3 shrink-0 transition-transform"
        :class="open ? 'rotate-90' : ''"
        aria-hidden="true"
      />
      <icon-lucide-wrench class="size-3 shrink-0" aria-hidden="true" />
      <span class="truncate">{{ tools.length }} 件 · {{ summary }}</span>
      <span class="ms-auto flex shrink-0 items-center gap-1.5">
        <icon-lucide-loader-circle v-if="running" class="size-3 animate-spin" aria-hidden="true" />
        <icon-lucide-triangle-alert
          v-else-if="failed"
          class="size-3 text-error"
          aria-hidden="true"
        />
        <icon-lucide-check v-else class="size-3 text-success" aria-hidden="true" />
      </span>
    </button>

    <ul v-if="open" class="flex flex-col gap-1.5 border-t border-border/70 p-2">
      <li v-for="tool in tools" :key="tool.name + tool.detail" class="flex flex-col gap-1">
        <div class="flex items-center gap-1.5 text-surface">
          <span class="font-medium">{{ tool.name }}</span>
          <span v-if="tool.detail" class="text-muted">{{ tool.detail }}</span>
          <span
            v-if="tool.nodeLabel"
            class="rounded border border-accent/40 bg-accent/10 px-1 text-primary"
            >{{ tool.nodeLabel }}</span
          >
          <icon-lucide-loader-circle
            v-if="tool.status === 'running'"
            class="size-3 animate-spin text-muted"
            aria-hidden="true"
          />
          <icon-lucide-triangle-alert
            v-else-if="tool.status === 'error'"
            class="size-3 text-error"
            aria-hidden="true"
          />
          <icon-lucide-check v-else class="size-3 text-success" aria-hidden="true" />
        </div>
        <pre
          v-if="tool.input"
          class="overflow-x-auto rounded bg-black/30 px-2 py-1 font-mono text-[0.65rem] text-muted"
        ><span class="text-muted/60">in </span>{{ tool.input }}</pre>
        <pre
          v-if="tool.output"
          class="overflow-x-auto rounded bg-black/30 px-2 py-1 font-mono text-[0.65rem] text-muted"
        ><span class="text-muted/60">out </span>{{ tool.output }}</pre>
      </li>
    </ul>
  </div>
</template>
