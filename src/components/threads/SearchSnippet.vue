<script setup lang="ts">
import { computed } from 'vue'

import { AGENTS } from '@/app/threads/mock/store'

import Avatar from './Avatar.vue'

/**
 * A faint glimpse of where a search hit a message: who wrote it, a few words either side, and
 * the matched words lightly marked.
 */
const { text, query, author } = defineProps<{ text: string; query: string; author: string }>()

// The list is narrow: keep only a few words before the hit, so the hit itself stays in view.
const BEFORE = 5
const AFTER = 28

const parts = computed(() => {
  const at = text.toLowerCase().indexOf(query.trim().toLowerCase())
  if (at === -1)
    return {
      pre: '',
      hit: '',
      post: text.slice(0, BEFORE + AFTER),
      cut: [false, text.length > BEFORE + AFTER]
    }
  const start = Math.max(0, at - BEFORE)
  const end = Math.min(text.length, at + query.trim().length + AFTER)
  return {
    pre: text.slice(start, at),
    hit: text.slice(at, at + query.trim().length),
    post: text.slice(at + query.trim().length, end),
    cut: [start > 0, end < text.length]
  }
})
const agent = computed(() => AGENTS[author])
</script>

<template>
  <span class="flex min-w-0 items-center gap-1 text-2xs text-muted/80">
    <Avatar
      :name="author"
      :color="agent?.color"
      :ai="!!agent"
      size="sm"
      class="scale-90 opacity-70"
    />
    <span class="truncate">
      <template v-if="parts.cut[0]">…</template>{{ parts.pre
      }}<mark class="rounded-sm bg-accent/20 px-0.5 text-surface/90">{{ parts.hit }}</mark
      >{{ parts.post }}<template v-if="parts.cut[1]">…</template>
    </span>
  </span>
</template>
