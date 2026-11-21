<script setup lang="ts">
import { computed } from 'vue'

import { closeThread, mockUI, threadById } from '@/app/threads/mock/store'

import Avatar from './Avatar.vue'
import StateMark from './StateMark.vue'
import ThreadWindow from './ThreadWindow.vue'

/**
 * On a phone, the thread in front fills the screen, its composer at the bottom, rather than
 * floating beside its layer: there is no room for a window there. Back closes it, and the list
 * in the bottom sheet opens it again.
 */
const thread = computed(() => {
  const id = mockUI.focused
  return id && mockUI.openWindows.has(id) ? threadById(id) : undefined
})
</script>

<template>
  <section
    v-if="thread"
    data-test-id="thread-mobile-sheet"
    :data-thread-window="thread.id"
    data-focused
    class="fixed inset-0 z-40 flex h-dvh flex-col bg-panel pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] text-xs text-surface"
  >
    <header class="flex shrink-0 items-center gap-2 border-b border-border px-2 py-2">
      <!-- No tooltip: a phone has no hover; the label is read out. -->
      <button
        aria-label="スレッドを閉じる"
        type="button"
        class="rounded p-2 text-muted hover:bg-hover hover:text-surface"
        @click="closeThread(thread.id)"
      >
        <icon-lucide-chevron-left class="size-5" data-direction="reading" aria-hidden="true" />
      </button>
      <Avatar :name="thread.agent.name" :color="thread.agent.color" ai />
      <div class="min-w-0 flex-1">
        <div class="truncate text-sm font-semibold">{{ thread.title }}</div>
        <div class="truncate text-2xs text-muted">{{ thread.stateDetail }}</div>
      </div>
      <StateMark :state="thread.state" />
    </header>
    <ThreadWindow :thread="thread" focused docked />
  </section>
</template>
