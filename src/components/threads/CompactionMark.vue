<script setup lang="ts">
import { vTestId } from '@open-pencil/vue/testing'

/**
 * Where the agent's CLI summarized the conversation to go on from the summary: a line across the
 * conversation, as paseo has it. The conversation itself stays above it.
 */
const { running = false } = defineProps<{ running?: boolean }>()
</script>

<template>
  <div
    class="flex min-w-0 flex-1 items-center gap-2 text-2xs text-muted"
    v-test-id="running ? 'thread-compacting' : 'thread-compacted'"
  >
    <span class="h-px flex-1 bg-border" />
    <icon-lucide-loader-circle
      v-if="running"
      class="size-3.5 shrink-0 animate-spin"
      aria-hidden="true"
    />
    <icon-lucide-scissors v-else class="size-3.5 shrink-0" aria-hidden="true" />
    <span role="status">{{
      running ? 'コンテキストを圧縮中' : 'コンテキストが自動的に圧縮されました'
    }}</span>
    <span class="h-px flex-1 bg-border" />
  </div>
</template>
