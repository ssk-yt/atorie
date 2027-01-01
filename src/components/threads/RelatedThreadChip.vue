<script setup lang="ts">
import { computed } from 'vue'

import { useEditorStore } from '@/app/editor/active-store'
import { openRelatedThread } from '@/app/threads/isles'
import { threadById } from '@/app/threads/mock/store'
import Tip from '@/components/ui/overlay/Tip.vue'

import Avatar from './Avatar.vue'
import StateMark from './StateMark.vue'

// The root is the tooltip's wrapper, which takes no box: attributes go to the element inside.
defineOptions({ inheritAttrs: false })

/** A button to a child or the parent thread, opening it as a window beside this one. */
const {
  threadId,
  fromId,
  compact = false
} = defineProps<{
  threadId: string
  fromId: string
  /** A smaller form for inside a header line. */
  compact?: boolean
}>()
const store = useEditorStore()
const thread = computed(() => threadById(threadId))
</script>

<template>
  <Tip
    v-if="thread"
    :label="`${thread.startedBy === fromId ? '立てたスレッド' : threadById(fromId)?.startedBy === threadId ? '起点のスレッド' : 'スレッド'}を開く: ${thread.title}`"
    ><button
      v-bind="$attrs"
      type="button"
      class="inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-md border border-border bg-input text-surface hover:border-accent/60 hover:bg-hover"
      :class="compact ? 'px-1 py-px text-2xs' : 'px-2 py-1 text-2xs'"
      @pointerdown.stop
      @click.stop="openRelatedThread(store, threadId, fromId)"
    >
      <icon-lucide-corner-down-right
        v-if="thread.startedBy === fromId"
        class="size-3 shrink-0 text-muted"
        aria-hidden="true"
      />
      <icon-lucide-corner-left-up
        v-else-if="threadById(fromId)?.startedBy === threadId"
        class="size-3 shrink-0 text-muted"
        aria-hidden="true"
      />
      <Avatar :name="thread.agent.name" :color="thread.agent.color" ai size="sm" />
      <span class="truncate">{{ thread.title }}</span>
      <StateMark v-if="!compact" :state="thread.state" />
      <icon-lucide-arrow-up-right class="size-3 shrink-0 text-muted" aria-hidden="true" /></button
  ></Tip>
</template>
