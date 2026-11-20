<script setup lang="ts">
import type { InboxKind } from '@/app/threads/mock/inbox'

/** What happened, as one icon: mentioned, replied, waiting for permission, asked, finished. */
const { kind } = defineProps<{ kind: InboxKind }>()
</script>

<template>
  <icon-lucide-at-sign v-if="kind === 'mention'" aria-hidden="true" />
  <icon-lucide-reply v-else-if="kind === 'reply'" aria-hidden="true" />
  <icon-lucide-hand v-else-if="kind === 'permission'" aria-hidden="true" />
  <icon-lucide-message-circle-question v-else-if="kind === 'question'" aria-hidden="true" />
  <icon-lucide-corner-down-right v-else-if="kind === 'continued'" aria-hidden="true" />
  <icon-lucide-arrow-right-left v-else-if="kind === 'takeover'" aria-hidden="true" />
  <icon-lucide-check v-else aria-hidden="true" />
</template>
