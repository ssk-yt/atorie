<script setup lang="ts">
import { computed } from 'vue'

import { CLI_LABELS } from '@open-pencil/threads/protocol'

import { threadsLive } from '@/app/threads/enabled'
import { editAgentHere } from '@/app/threads/live/agents'
import { liveRoom, modelLabel } from '@/app/threads/live/session'
import { agentDef, TOOL_GROUPS } from '@/app/threads/mock/agents'
import Tip from '@/components/ui/overlay/Tip.vue'

import Avatar from './Avatar.vue'

/**
 * What an agent in the roster is, on hover: its name, role, how it runs and what it may use,
 * with a way into its editor and a way to start a thread with it.
 */
const { name, at } = defineProps<{ name: string; at: { left: number; bottom: number } }>()
const emit = defineEmits<{ enter: []; leave: []; start: [name: string] }>()
const def = computed(() => agentDef(name))
const tools = computed(() =>
  TOOL_GROUPS.filter((g) => def.value?.tools.includes(g.id)).map((g) => g.label)
)
</script>

<template>
  <Teleport to="body">
    <div
      v-if="def"
      class="fixed z-[900] w-64 rounded-lg border border-border bg-panel p-3 text-xs text-surface shadow-2xl"
      :style="{ left: `${at.left}px`, bottom: `${at.bottom}px` }"
      @pointerenter="emit('enter')"
      @pointerleave="emit('leave')"
    >
      <div class="flex items-center gap-2">
        <Avatar :name="def.name" :color="def.color" ai />
        <div class="min-w-0 flex-1">
          <div class="truncate font-semibold">{{ def.name }}</div>
          <div class="truncate text-2xs text-muted">{{ def.description }}</div>
        </div>
      </div>
      <div class="mt-2 flex flex-wrap gap-1 text-2xs">
        <span class="rounded bg-hover px-1.5 py-0.5"
          >{{ CLI_LABELS[def.runtime] }} ·
          {{ threadsLive ? modelLabel(def.model) : def.model }}</span
        >
        <span class="rounded bg-hover px-1.5 py-0.5 capitalize">{{ def.effort }}</span>
        <span v-if="def.orchestrates" class="rounded bg-hover px-1.5 py-0.5">まとめ役</span>
      </div>
      <Tip :label="tools.join('、')"
        ><div class="mt-1.5 truncate text-2xs text-muted">
          できること: {{ tools.join('、') }}
        </div></Tip
      >
      <div class="mt-2.5 flex items-center justify-end gap-1 border-t border-border pt-2">
        <Tip label="このエージェントでスレッドを始める"
          ><button
            aria-label="このエージェントでスレッドを始める"
            type="button"
            class="rounded p-1 text-muted hover:bg-hover hover:text-surface"
            @click="emit('start', def.name)"
          >
            <icon-lucide-message-square-plus class="size-3.5" aria-hidden="true" /></button
        ></Tip>
        <Tip label="編集"
          ><button
            aria-label="編集"
            type="button"
            class="rounded p-1 text-muted hover:bg-hover hover:text-surface"
            data-test-id="agent-hover-edit"
            @click="editAgentHere(threadsLive ? liveRoom() : null, def.name)"
          >
            <icon-lucide-pencil class="size-3.5" aria-hidden="true" /></button
        ></Tip>
      </div>
    </div>
  </Teleport>
</template>
