<script setup lang="ts">
import { computed } from 'vue'

import { mentionTargetForAccount } from '@/app/threads/mock/mentions'

import Avatar from './Avatar.vue'

/** The avatar of an entry in the comment composer's `@` list, in the threads mock. */
const { account } = defineProps<{ account: string }>()
const target = computed(() => mentionTargetForAccount(account))
</script>

<template>
  <Avatar
    v-if="target?.kind === 'agent'"
    :name="target.name"
    :color="target.agent.color"
    ai
    size="sm"
  />
  <span
    v-else-if="target?.kind === 'member'"
    class="flex size-4 shrink-0 items-center justify-center rounded-full text-[0.55rem] font-semibold text-white"
    :style="{ background: target.color }"
    >{{ target.name.slice(0, 1).toUpperCase() }}</span
  >
</template>
